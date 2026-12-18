// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 BEAM
//
// BEAM Miner main process. Security posture:
// - UI runs sandboxed, context-isolated, no Node integration, strict CSP, local files only.
// - Every outgoing request from the UI is intercepted: non-local requests are blocked and logged
//   (visible on the Transparency page). Phase 1 makes no network connections at all.
// - No remote access, no telemetry, no auto-start unless the user turns it on.

const { app, BrowserWindow, ipcMain, safeStorage, session, shell, powerSaveBlocker } = require('electron');
const path = require('node:path');
const hardware = require('./hardware');
const caps = require('./capabilities');
const config = require('./config');
const { createStore } = require('./secrets');
const net = require('./net');
const { createUpdater } = require('./updater');
const { createEngines, XMRIG_CUDA, hugePagesStatus, requestHugePages } = require('./engines');
const { createEarnings } = require('./earnings');
const { createMiner } = require('./miner');
const os = require('node:os');
const crypto = require('node:crypto');
const VERSION = require('../../package.json').version;

if (!app.requestSingleInstanceLock()) app.quit();

const dataDir = app.getPath('userData');
const earnings = createEarnings(dataDir, address => require('./miner').coinFor(address));
const configFile = path.join(dataDir, 'settings.json');
let settings;
let secrets;
let hwCache = null;
let updater;
let engines;
let cudaEngine;
const miners = { cpu: null, gpu: null };
// Engines and mining files live here. Default: the app data folder. settings.json "engines.folder" can move them,
// e.g. into a folder already excluded from antivirus, so Windows Security stops quarantining miners.
const runtimeDir = () => settings.engines.folder || dataDir;
const anyMining = () => Boolean(miners.cpu?.status().want || miners.gpu?.status().want);
const stopAll = reason => { miners.cpu?.stop(reason); miners.gpu?.stop(reason); };
let sleepBlock = null;
let restartingForUpdate = false;
// Plain-text diagnostics (no addresses, no keys): why the app started, updated or stopped. Lives next to settings.json.
const diag = msg => { try { require('node:fs').appendFileSync(path.join(dataDir, 'beam.log'), `${new Date().toISOString()} v${VERSION} ${msg}\n`); } catch { /* never block on logging */ } };
process.on('uncaughtException', err => diag(`uncaught: ${err.stack ?? err}`));

async function getHardware(force = false) {
  if (!hwCache || force) {
    const hw = await hardware.detect();
    const capabilities = caps.assessCapabilities(hw);
    hwCache = { hw, capabilities, recommendedLimits: caps.defaultLimits(hw), recommendations: caps.recommendations(hw, capabilities) };
  }
  return hwCache;
}

function applyLoginItem() {
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: settings.startup.launchOnLogin });
}

function lockDownNetwork() {
  session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
    const local = details.url.startsWith('file:') || details.url.startsWith('devtools:');
    if (!local) {
      net.record({ url: details.url, method: details.method, purpose: 'App window request', action: 'blocked' });
    }
    cb({ cancel: !local });
  });
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 1040, minHeight: 680,
    backgroundColor: '#0b0f14', title: 'BEAM Miner', show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true,
    },
  });
  win.setMenu(null);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url); // links open in the user's browser
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  return win;
}

/** Only our own page may call IPC. */
function handle(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!event.senderFrame?.url.startsWith('file:')) throw new Error('Rejected IPC from untrusted frame');
    return fn(...args);
  });
}

handle('app:info', () => ({
  version: VERSION, electron: process.versions.electron, packaged: app.isPackaged,
  dataDir, configFile,
}));
handle('hw:detect', () => getHardware());
handle('hw:redetect', () => getHardware(true));
handle('hw:telemetry', async () => hardware.telemetry((await getHardware()).hw.cpu.tempAvailable));
handle('config:get', () => settings);
handle('config:set', patch => {
  settings = config.applyPatch(settings, patch);
  config.save(configFile, settings);
  if ('startup.launchOnLogin' in patch) applyLoginItem();
  return settings;
});
handle('secret:status', () => ({ gemini: secrets.has('gemini'), encryptionAvailable: safeStorage.isEncryptionAvailable() }));
handle('secret:setGemini', key => { secrets.set('gemini', key); return true; });
handle('secret:clearGemini', () => { secrets.clear('gemini'); return true; });
handle('net:log', () => net.log);
handle('update:status', () => ({ ...updater.status(), restarting: restartingForUpdate }));
handle('update:check', () => updater.check());
handle('update:install', () => updater.install());
handle('device:info', () => ({ id: settings.device.id, name: settings.device.name || os.hostname(), hostname: os.hostname(), platform: process.platform }));
handle('app:openData', () => shell.openPath(dataDir));
const hasNvidia = async () => (await getHardware()).hw.gpus.some(g => g.vendor === 'nvidia');
handle('engine:status', async () => ({ ...(await engines.status()), cuda: (await hasNvidia()) ? await cudaEngine.status() : null }));
handle('engine:install', async () => {
  const s = await engines.status();
  if (s.state !== 'ready') await engines.install();
  if (await hasNvidia() && (await cudaEngine.status()).state !== 'ready') await cudaEngine.install();
});
handle('engine:allowDefender', () => engines.requestDefenderExclusion());
const hugePagesMarker = () => path.join(dataDir, 'huge-pages-granted');
handle('engine:hugePages', () => hugePagesStatus(hugePagesMarker()));
handle('engine:enableHugePages', async () => { const r = await requestHugePages(hugePagesMarker()); diag(`huge pages request: ${r}`); return r; });
handle('earnings:cached', () => settings.mining.address ? earnings.cached(settings.mining.address) : null);
handle('earnings:refresh', () => { if (!settings.mining.address) throw new Error('Start mining once so the app knows your receiving address.'); return earnings.refresh(settings.mining.address); });
const idle = { running: false, want: false, log: [] };
handle('miner:status', () => ({ cpu: miners.cpu?.status() ?? idle, gpu: miners.gpu?.status() ?? idle }));
handle('miner:start', async ({ address, worker, useCpu, useGpu }) => {
  if (!useCpu && !useGpu) throw new Error('Pick CPU, GPU, or both.');
  const eng = await engines.status();
  if (eng.state !== 'ready') throw new Error(eng.message ?? 'Install XMRig first.');
  const cuda = useGpu ? await cudaEngine.status() : null;
  if (useGpu && cuda.state !== 'ready') throw new Error(cuda.message ?? 'Install the GPU engine first (Download button above).');
  settings = config.applyPatch(settings, { 'mining.address': address, 'mining.worker': worker || null, 'mining.useCpu': Boolean(useCpu), 'mining.useGpu': Boolean(useGpu) });
  config.save(configFile, settings);
  const { recommendedLimits } = await getHardware();
  const threads = settings.limits.cpuThreads ?? recommendedLimits.cpuThreads;
  const run = (device, extra) => {
    miners[device] = createMiner({ device, exePath: eng.exePath, workDir: path.join(runtimeDir(), 'mining', device), onEvent: miningChanged, ...extra });
    miners[device].start({ address, worker, threads });
    const pool = miners[device].status().pool;
    net.record({ method: 'STRATUM', url: `stratum+tcp://${pool.url}`, purpose: `Mining pool ${pool.name}, ${device.toUpperCase()} (XMRig connects directly)`, action: 'allowed' });
  };
  // Validate the GPU route before starting anything, so a BTC address doesn't leave the CPU half started.
  if (useGpu && !miners.gpu?.status().want) run('gpu', { cudaLoader: cuda.exePath });
  if (useCpu && !miners.cpu?.status().want) run('cpu', {});
  return { cpu: miners.cpu?.status() ?? idle, gpu: miners.gpu?.status() ?? idle };
});
handle('miner:stop', () => { stopAll(); return { cpu: miners.cpu?.status() ?? idle, gpu: miners.gpu?.status() ?? idle }; });

// Keep Windows awake while mining (the screen may still turn off), and stop XMRig with the app.
function miningChanged() {
  if (anyMining() && sleepBlock === null) sleepBlock = powerSaveBlocker.start('prevent-app-suspension');
  if (!anyMining() && sleepBlock !== null) { powerSaveBlocker.stop(sleepBlock); sleepBlock = null; }
}

app.on('second-instance', () => {
  const [w] = BrowserWindow.getAllWindows();
  if (w) { if (w.isMinimized()) w.restore(); w.focus(); }
});

app.whenReady().then(() => {
  diag(`start${process.argv.includes('--updated') ? ' after update' : ''}`);
  settings = config.load(configFile);
  if (!settings.device.id) { // one-time identity for this PC; used later by multi-device features, never sent anywhere today
    settings.device.id = crypto.randomUUID();
    config.save(configFile, settings);
  }
  secrets = createStore(path.join(dataDir, 'secrets.json'), safeStorage);
  lockDownNetwork();
  createWindow();
  getHardware().catch(() => {}); // warm the cache; UI will show any error itself
  engines = createEngines(runtimeDir());
  cudaEngine = createEngines(runtimeDir(), XMRIG_CUDA);
  for (const d of ['mining', 'mining/cpu', 'mining/gpu']) createMiner({ exePath: null, workDir: path.join(runtimeDir(), d) }).killStray(); // XMRig left over from a crash
  // Temperature guard: stop CPU or GPU mining above the user's limits (CPU only where Windows reports its temperature).
  setInterval(async () => {
    if (!anyMining()) return;
    const { hw } = await getHardware();
    const t = await hardware.telemetry(hw.cpu.tempAvailable);
    if (miners.cpu?.status().want && t.cpu.tempC != null && t.cpu.tempC > settings.limits.cpuMaxTempC) miners.cpu.stop(`Stopped: CPU reached ${Math.round(t.cpu.tempC)} °C, above your ${settings.limits.cpuMaxTempC} °C limit.`);
    const g = Math.max(...t.nvidia.map(n => n.tempC ?? 0));
    if (miners.gpu?.status().want && g > settings.limits.gpuMaxTempC) miners.gpu.stop(`Stopped: GPU reached ${g} °C, above your ${settings.limits.gpuMaxTempC} °C limit.`);
  }, 15000);
  const localFolder = settings.updates.localFolder;
  updater = createUpdater(app, VERSION, { localFolder });
  const autoCheck = () => { if (settings.updates.autoCheck && app.isPackaged) updater.check(); };
  // At launch nothing is mining yet, so a verified update found right away is applied immediately (restart into the new version).
  setTimeout(async () => {
    if (!settings.updates.autoCheck || !app.isPackaged) return;
    if ((await updater.check()).status !== 'ready' || anyMining()) return;
    // Say so on screen first: an app that silently vanishes looks like a crash.
    restartingForUpdate = true;
    diag(`updating to ${updater.status().latest} at launch`);
    setTimeout(() => updater.install(), 5000);
  }, localFolder ? 3000 : 15000);
  // Local builds are a file read, so check every minute; GitHub every 6 hours.
  setInterval(autoCheck, localFolder ? 60 * 1000 : 6 * 60 * 60 * 1000);
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => { stopAll(); if (updater?.installOnQuit()) diag('installing update on close'); diag('quit'); });
app.on('render-process-gone', (_e, _w, d) => diag(`window process gone: ${d.reason} (${d.exitCode})`));
app.on('child-process-gone', (_e, d) => { if (d.reason !== 'clean-exit') diag(`${d.type} process gone: ${d.reason} (${d.exitCode})`); });
