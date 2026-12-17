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
const { createEngines } = require('./engines');
const { createMiner } = require('./miner');
const os = require('node:os');
const crypto = require('node:crypto');
const VERSION = require('../../package.json').version;

if (!app.requestSingleInstanceLock()) app.quit();

const dataDir = app.getPath('userData');
const configFile = path.join(dataDir, 'settings.json');
let settings;
let secrets;
let hwCache = null;
let updater;
let engines;
let miner;
let sleepBlock = null;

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
handle('update:status', () => updater.status());
handle('update:check', () => updater.check());
handle('update:install', () => updater.install());
handle('device:info', () => ({ id: settings.device.id, name: settings.device.name || os.hostname(), hostname: os.hostname(), platform: process.platform }));
handle('app:openData', () => shell.openPath(dataDir));
handle('engine:status', () => engines.status());
handle('engine:install', () => engines.install());
handle('engine:allowDefender', () => engines.requestDefenderExclusion());
handle('miner:status', () => miner?.status() ?? { running: false, log: [] });
handle('miner:start', async ({ address, worker }) => {
  const eng = await engines.status();
  if (eng.state !== 'ready') throw new Error(eng.message ?? 'Install XMRig first.');
  settings = config.applyPatch(settings, { 'mining.address': address, 'mining.worker': worker || null });
  config.save(configFile, settings);
  const { recommendedLimits } = await getHardware();
  const threads = settings.limits.cpuThreads ?? recommendedLimits.cpuThreads;
  miner = miner?.exePath === eng.exePath ? miner : Object.assign(createMiner({ exePath: eng.exePath, workDir: path.join(dataDir, 'mining'), onEvent: miningChanged }), { exePath: eng.exePath });
  miner.start({ address, worker, threads });
  const pool = miner.status().pool;
  net.record({ method: 'STRATUM', url: `stratum+tcp://${pool.url}`, purpose: `Mining pool ${pool.name} (XMRig connects directly)`, action: 'allowed' });
  return miner.status();
});
handle('miner:stop', () => { miner?.stop(); return miner?.status(); });

// Keep Windows awake while mining (the screen may still turn off), and stop XMRig with the app.
function miningChanged(evt) {
  if (evt === 'started' && sleepBlock === null) sleepBlock = powerSaveBlocker.start('prevent-app-suspension');
  if (evt === 'stopped' && sleepBlock !== null) { powerSaveBlocker.stop(sleepBlock); sleepBlock = null; }
}

app.on('second-instance', () => {
  const [w] = BrowserWindow.getAllWindows();
  if (w) { if (w.isMinimized()) w.restore(); w.focus(); }
});

app.whenReady().then(() => {
  settings = config.load(configFile);
  if (!settings.device.id) { // one-time identity for this PC; used later by multi-device features, never sent anywhere today
    settings.device.id = crypto.randomUUID();
    config.save(configFile, settings);
  }
  secrets = createStore(path.join(dataDir, 'secrets.json'), safeStorage);
  lockDownNetwork();
  createWindow();
  getHardware().catch(() => {}); // warm the cache; UI will show any error itself
  engines = createEngines(dataDir);
  createMiner({ exePath: null, workDir: path.join(dataDir, 'mining') }).killStray(); // an XMRig left over from a crash
  // Temperature guard: stop mining above the user's CPU limit (only where Windows reports CPU temperature).
  setInterval(async () => {
    if (!miner?.status().want) return;
    const { hw } = await getHardware();
    const t = (await hardware.telemetry(hw.cpu.tempAvailable)).cpu.tempC;
    if (t != null && t > settings.limits.cpuMaxTempC) miner.stop(`Stopped: CPU reached ${Math.round(t)} °C, above your ${settings.limits.cpuMaxTempC} °C limit.`);
  }, 15000);
  const localFolder = settings.updates.localFolder;
  updater = createUpdater(app, VERSION, { localFolder });
  const autoCheck = () => { if (settings.updates.autoCheck && app.isPackaged) updater.check(); };
  // At launch nothing is mining yet, so a verified update found right away is applied immediately (restart into the new version).
  setTimeout(async () => {
    if (!settings.updates.autoCheck || !app.isPackaged) return;
    if ((await updater.check()).status === 'ready' && !miner?.status().want) updater.install();
  }, localFolder ? 3000 : 15000);
  // Local builds are a file read, so check every minute; GitHub every 6 hours.
  setInterval(autoCheck, localFolder ? 60 * 1000 : 6 * 60 * 60 * 1000);
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => { miner?.stop(); updater?.installOnQuit(); });
