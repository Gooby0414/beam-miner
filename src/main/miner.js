// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 BEAM
//
// Runs XMRig as a normal, visible child process (xmrig.exe in Task Manager) with a config file
// BEAM Miner writes in plain JSON, which the user can read. Stats come from XMRig's own HTTP API,
// bound to 127.0.0.1 only and protected by a random token. Mining only starts from start(),
// which only the user's click on "Start mining" calls.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFile, execFileSync } = require('node:child_process');
const http = require('node:http');

// ---- Bitcoin address checksums: a one-character typo would otherwise pass and the pools would pay a stranger. ----
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
/** Legacy (1...) and P2SH (3...) mainnet: base58check, double SHA-256. */
function validBase58Btc(a) {
  let n = 0n;
  for (const c of a) { const i = B58.indexOf(c); if (i < 0) return false; n = n * 58n + BigInt(i); }
  let hex = n.toString(16); if (hex.length % 2) hex = '0' + hex;
  const bytes = Buffer.concat([Buffer.alloc(a.match(/^1*/)[0].length), Buffer.from(hex, 'hex')]);
  if (bytes.length !== 25 || ![0x00, 0x05].includes(bytes[0])) return false;
  const sha = b => require('node:crypto').createHash('sha256').update(b).digest();
  return sha(sha(bytes.subarray(0, 21))).subarray(0, 4).equals(bytes.subarray(21));
}
/** Native SegWit (bc1q..., BIP173 bech32) and Taproot (bc1p..., BIP350 bech32m), mainnet only. */
function validBech32Btc(addr) {
  const CS = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
  if (addr !== addr.toLowerCase() && addr !== addr.toUpperCase()) return false;
  const a = addr.toLowerCase();
  if (!a.startsWith('bc1') || a.length > 90) return false;
  const data = [...a.slice(3)].map(c => CS.indexOf(c));
  if (data.length < 7 || data.some(d => d < 0)) return false;
  const polymod = v => { let chk = 1; for (const x of v) { const top = chk >>> 25; chk = ((chk & 0x1ffffff) << 5) ^ x;
    [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3].forEach((g, i) => { if ((top >>> i) & 1) chk ^= g; }); } return chk >>> 0; };
  const mod = polymod([3, 3, 0, 2, 3, ...data]); // hrp "bc" expanded
  const ver = data[0];
  if (mod !== (ver === 0 ? 1 : 0x2bc830a3)) return false; // v0 = bech32, v1+ = bech32m
  let acc = 0, bits = 0; const prog = [];
  for (const d of data.slice(1, -6)) { acc = (acc << 5) | d; bits += 5; while (bits >= 8) { bits -= 8; prog.push((acc >> bits) & 0xff); } }
  if (bits >= 5 || (acc & ((1 << bits) - 1))) return false;
  if (ver > 16 || prog.length < 2 || prog.length > 40) return false;
  return ver === 0 ? prog.length === 20 || prog.length === 32 : true;
}
const validBtc = a => typeof a === 'string' && (/^[13]/.test(a) ? validBase58Btc(a) : validBech32Btc(a));
/** Looks like BTC but fails its checksum: almost always a typo or a cut-off paste. */
const looksLikeBtc = a => /^[13][1-9A-HJ-NP-Za-km-z]{24,34}$|^bc1[0-9a-z]{6,87}$/i.test(a || '');

// Pool terms checked against each pool's own API or servers on 2026-12-17. Each payout coin has one route per device.
const XMR_ROUTE = {
  name: 'MoneroOcean', user: address => address, pass: worker => worker,
  fee: '0% pool fee',
  payout: 'Paid in XMR. Minimum 0.003 XMR once you lower it on the pool dashboard (default 0.3 XMR). Withdrawal fee up to 0.0004 XMR.',
  dashboard: 'https://moneroocean.stream/', source: 'https://api.moneroocean.stream/config',
};
const POOLS = {
  XMR: {
    coin: 'XMR',
    // Monero standard (4...) or subaddress (8...), 95 base58 characters.
    // shortcut: format check only, no Keccak checksum; the pool rejects a bad address at login and we show that error.
    address: /^[48][1-9A-HJ-NP-Za-km-z]{94}$/,
    cpu: { ...XMR_ROUTE, url: 'gulf.moneroocean.stream:10128', tlsUrl: 'gulf.moneroocean.stream:20128', algo: 'rx/0', label: 'RandomX' },
    gpu: { ...XMR_ROUTE, url: 'gulf.moneroocean.stream:10128', tlsUrl: 'gulf.moneroocean.stream:20128', algo: 'kawpow', label: 'KawPow' },
  },
  BTC: {
    coin: 'BTC',
    address: { test: validBtc }, // full checksum check, not just the shape
    // CPU: RandomX earns about 2.4x what GhostRider does on this class of CPU (measured 2026-12-17), so BTC goes via unMineable.
    cpu: {
      name: 'unMineable', url: 'rx.unmineable.com:3333', tlsUrl: 'rx.unmineable.com:4444', algo: 'rx/0', label: 'RandomX',
      user: (address, worker) => `BTC:${address}.${worker}`, pass: () => 'x',
      fee: '1% pool fee; mined XMR is converted to BTC',
      payout: 'Paid in BTC to this address once the balance passes 0.00075 BTC. No account needed.',
      dashboard: 'https://unmineable.com/ (search your address)', source: 'https://api.unminable.com/v4/coin/BTC',
    },
    // GPU: zpool, no account. (unMineable dropped KawPow; NiceHash only pays NiceHash account addresses.)
    gpu: {
      name: 'zpool', url: 'kawpow.na.mine.zpool.ca:1325', algo: 'kawpow', label: 'KawPow',
      user: address => address, pass: worker => `c=BTC,ID=${worker}`,
      fee: '1% pool fee; mined coins are converted to BTC',
      payout: 'Paid in BTC to this address once a day when the balance is above 0.00075 BTC. No account needed.',
      dashboard: 'https://www.zpool.ca/wallet (paste your address)', source: 'https://www.zpool.ca/api/status',
    },
  },
};

/** Which payout coin an address belongs to, or null. */
const coinFor = address => Object.keys(POOLS).find(c => POOLS[c].address.test(address)) ?? null;

/** The pool route for this coin/device; for BTC on the GPU the optimizer can pick another zpool algorithm. */
function routeFor(coin, device, algo = null, port = null) {
  const r = POOLS[coin][device];
  if (!(coin === 'BTC' && algo && port)) return r;
  // zpool for any algorithm the optimizer picks (the BTC GPU route is already zpool; reuse its payout text and fee)
  return { ...POOLS.BTC.gpu, url: `${algo.toLowerCase()}.na.mine.zpool.ca:${port}`, algo, label: algo };
}

/**
 * SRBMiner-MULTI command line: GPU only, NVIDIA only, no CPU or MSR changes.
 * No --api-enable: its API listens on every network interface (0.0.0.0) with no way to limit it to this PC,
 * so stats are read from its log file instead.
 */
function buildSrbArgs({ device = 'gpu', address, worker, algo, engineAlgo = null, port, threads, logFile }) {
  const r = routeFor('BTC', device, algo, port);
  const only = device === 'gpu' ? ['--disable-cpu', '--disable-gpu-amd', '--disable-gpu-intel']
    : ['--disable-gpu', '--cpu-threads', String(threads), '--cpu-threads-priority', '1']; // 1 = lowest, keeps the PC responsive
  return ['--algorithm', engineAlgo ?? algo, '--pool', r.url, '--wallet', r.user(address, worker), '--password', r.pass(`${worker}-${device}`),
    // Its watchdog answers a GPU driver crash by starting a second copy of itself that BEAM can't see or stop. BEAM does the restarting.
    ...only, '--disable-msr-tweaks', '--disable-worker-watchdog', '--log-file', logFile];
}

/** device 'cpu': RandomX on `threads` CPU threads. device 'gpu': KawPow on NVIDIA through the CUDA plugin at `cudaLoader`. */
/** The app's environment minus switches (DYLD_*, LD_*, OPENSSL_*) another program could use to load code into the engine. */
const engineEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DYLD_|LD_|OPENSSL_)/i.test(k)));

function buildConfig({ device = 'cpu', address, worker, threads, cudaLoader, port, token, onBattery = false }) {
  const pool = POOLS[coinFor(address)];
  const gpu = device === 'gpu';
  const route = pool[device];
  return {
    autosave: false,
    watch: false, // XMRig must not reload a config file another program rewrote while it runs
    background: false,
    colors: false,
    'donate-level': 1, // XMRig's minimum in official builds; goes to the XMRig developers, disclosed in the app
    'print-time': 30,
    http: { enabled: true, host: '127.0.0.1', port, 'access-token': token, restricted: true },
    cpu: gpu ? { enabled: false } : { enabled: true, 'huge-pages': true, priority: 1, rx: Array(threads).fill(-1) }, // priority 1 = below normal, keeps the PC responsive
    opencl: false,
    cuda: gpu ? { enabled: true, loader: cudaLoader } : false,
    'pause-on-battery': !onBattery, // XMRig shows 0 H/s while paused; status() reports it so the UI can say why
    // Encrypted pool connection first, so nobody on the network can read or rewrite the payout login; plain port only as a fallback.
    // shortcut: pools use self-signed certificates, so TLS here stops passive eavesdropping only, not an active man-in-the-middle
    // (who could still rewrite the payout login); pin tls-fingerprint if pools publish one. zpool has no TLS port.
    pools: [route.tlsUrl && { url: route.tlsUrl, tls: true }, { url: route.url, tls: false }].filter(Boolean)
      .map(p => ({ ...p, user: route.user(address, worker), pass: route.pass(worker), keepalive: true, algo: route.algo })),
  };
}

/**
 * Windows: ends every miner running from BEAM's own engines folder except the process ids in `keep`, and returns how many.
 * A miner that restarted itself has a new process id, so it can only be found by where its program file is.
 * With `done` it runs in the background and calls done(count); then a miner under 30 s old is left alone, as it may have just been started.
 */
function endLeftovers(enginesDir, keep = [], done = null) {
  if (process.platform !== 'win32') return 0;
  const script = `$dir = $env:BEAM_ENGINES.TrimEnd('\\') + '\\'; $keep = @($env:BEAM_KEEP -split ','); $before = (Get-Date).AddSeconds(-[int]$env:BEAM_AGE); $n = 0
Get-CimInstance Win32_Process -Filter "Name='SRBMiner-MULTI.exe' OR Name='xmrig.exe'" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($dir, 'OrdinalIgnoreCase') -and $_.CreationDate -le $before -and $keep -notcontains [string]$_.ProcessId } |
  ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop; $n++ } catch { } }
$n`;
  const args = ['-NoProfile', '-NonInteractive', '-Command', script];
  const opts = { encoding: 'utf8', windowsHide: true, timeout: 15000, env: { ...process.env, BEAM_ENGINES: enginesDir, BEAM_KEEP: keep.filter(Boolean).join(','), BEAM_AGE: done ? '30' : '0' } };
  const { POWERSHELL } = require('./sysdir');
  if (done) { execFile(POWERSHELL, args, opts, (err, out) => done(Number(out) || 0)); return 0; }
  try { return Number(execFileSync(POWERSHELL, args, opts)) || 0; } catch { return 0; }
}

const STUCK_MS = 10 * 60 * 1000; // long enough for SRBMiner's first tuning run

/** verify(): throws if an engine file changed; run right before every launch, so a file swapped after the last check never runs.
 * cleanUp(): ends leftover miners, also before every launch, so there is never more than one per device. */
function createMiner({ device = 'cpu', exePath, cudaLoader = null, srbExePath = null, workDir, onEvent = () => {}, verify = () => {}, cleanUp = () => {}, stuckMs = STUCK_MS }) {
  let child = null;
  let want = false;      // user asked for mining to run
  let opts = null;
  let api = null;        // { port, token }
  let stats = null;
  let error = null;
  let startedAt = null;
  let restarts = [];
  let pollTimer = null;
  let launchedAt = 0;
  let workedAt = 0;      // last time SRBMiner reported a speed above zero
  let batteryPaused = false;
  const log = [];
  const pidFile = path.join(workDir, 'xmrig.pid');
  // The engines may not open a file whose path has letters outside plain English (a Windows user name like "José"), so there
  // they get a bare file name and start in that folder.
  const plain = /^[\x20-\x7e]*$/.test(workDir);
  const arg = file => (plain ? path.join(workDir, file) : file);

  const addLog = line => { log.push(line); if (log.length > 200) log.shift(); };

  /** Kill an XMRig we started in a previous session that outlived the app (e.g. after a crash). */
  function killStray() {
    try {
      const pid = Number(fs.readFileSync(pidFile, 'utf8'));
      const out = process.platform === 'win32'
        ? execFileSync(require('./sysdir').sys32('tasklist.exe'), ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true })
        : execFileSync('/bin/ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8' });
      if (/xmrig(\.exe)?\s*"?$|xmrig\.exe|SRBMiner-MULTI\.exe/im.test(out)) process.kill(pid);
    } catch { /* nothing to clean up */ }
    fs.rmSync(pidFile, { force: true });
  }

  async function poll() {
    if (!api) return;
    if (opts.srb) { pollSrbLog(); return endIfStuck(); }
    try {
      // node:http with no keep-alive: fetch() reused sockets XMRig had closed, and stats froze.
      const j = await new Promise((resolve, reject) => {
        const req = http.get({ host: '127.0.0.1', port: api.port, path: '/2/summary', agent: false, timeout: 3000, headers: { Authorization: `Bearer ${api.token}` } }, res => {
          let body = '';
          res.on('data', d => { body += d; });
          res.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
        });
        req.on('timeout', () => req.destroy(new Error('timeout')));
        req.on('error', reject);
      });
      stats = {
        hashrate: j.hashrate?.total ?? [], // [10s, 60s, 15m] H/s
        highest: j.hashrate?.highest ?? null,
        sharesGood: j.results?.shares_good ?? 0,
        sharesTotal: j.results?.shares_total ?? 0,
        avgTime: j.results?.avg_time ?? null,
        pool: j.connection?.pool ?? null,
        ping: j.connection?.ping ?? null,
        algo: j.algo ?? null,
        hugePages: j.hugepages ?? null,
        paused: Boolean(j.paused),
        threads: opts.threads,
        uptime: j.uptime ?? 0,
        at: new Date().toISOString(),
      };
    } catch { /* XMRig still starting up */ }
  }

  const UNIT = { '': 1, k: 1e3, K: 1e3, M: 1e6, G: 1e9, T: 1e12 };
  /** With its own watchdog off, a hung SRBMiner stays at 0 H/s: end it, and the exit handler starts a new one. */
  function endIfStuck() {
    if (!child || Date.now() - Math.max(launchedAt, workedAt) < stuckMs) return;
    addLog(`[BEAM] No speed for ${Math.round(stuckMs / 60000)} minutes, restarting the miner`);
    workedAt = Date.now(); // once per hang
    child.kill();
  }

  /** SRBMiner's log file (not its console) has "Total: 47.64 kH/s [P:222.3W ... A:25 R:0 HW:0]" every 30 s. */
  function pollSrbLog() {
    let tail, writtenAt;
    try {
      const fd = fs.openSync(srbLog(), 'r');
      const { size, mtimeMs } = fs.fstatSync(fd);
      writtenAt = mtimeMs;
      const buf = Buffer.alloc(Math.min(16384, size));
      fs.readSync(fd, buf, 0, buf.length, size - buf.length);
      fs.closeSync(fd);
      tail = buf.toString('utf8');
    } catch { return; } // not written yet
    const totals = [...tail.matchAll(/Total: ([\d.]+) ([kKMGT]?)H\/s \[[^\]]*?A:(\d+) R:(\d+)/g)];
    const last = totals.at(-1);
    if (!last) return;
    const hs = Number(last[1]) * UNIT[last[2]];
    if (hs > 0 && writtenAt > launchedAt) workedAt = Math.max(workedAt, writtenAt); // a hung miner stops writing
    const recent = totals.slice(-2).map(m => Number(m[1]) * UNIT[m[2]]); // two readings ~ 1 min average
    const avg = recent.reduce((a, b) => a + b, 0) / recent.length;
    stats = { hashrate: [hs, avg, avg], highest: null, sharesGood: Number(last[3]), sharesTotal: Number(last[3]) + Number(last[4]),
      avgTime: null, pool: null, ping: null, algo: opts.algo, hugePages: null, threads: null,
      uptime: Math.round((Date.now() - launchedAt) / 1000), at: new Date().toISOString() };
  }
  const srbLog = () => path.join(workDir, 'srbminer.log');

  function launch() {
    api = { port: 40000 + crypto.randomInt(20000), token: crypto.randomBytes(24).toString('hex') };
    const cfgPath = path.join(workDir, 'xmrig-config.json');
    fs.mkdirSync(workDir, { recursive: true });
    error = null;
    stats = null;
    launchedAt = Date.now();
    try { cleanUp(); verify(); startEngine(cfgPath); } catch (err) { notStarted(err); }
  }

  /** It never ran: say so and stop, instead of showing "mining" with nothing behind it. */
  function notStarted(err) {
    if (child?.pid) child.kill();
    child = null; api = null; want = false; error = err.message;
    clearInterval(pollTimer); pollTimer = null;
    addLog(`[BEAM] Not started: ${err.message}`);
    onEvent('stopped');
  }

  function startEngine(cfgPath) {
    if (opts.srb) { launchSrb(); return recheck(null); }
    // Written last, right before XMRig reads it, as a new file (never through a link someone left there).
    const text = JSON.stringify(buildConfig({ ...opts, ...api, device, cudaLoader }), null, 2);
    fs.rmSync(cfgPath, { force: true });
    fs.writeFileSync(cfgPath, text, { flag: 'wx' });
    // The CUDA plugin's own DLLs (nvrtc) sit next to it; Windows only finds them through PATH.
    const env = cudaLoader ? { ...engineEnv(), PATH: `${path.dirname(cudaLoader)};${process.env.PATH}` } : engineEnv();
    child = spawn(exePath, ['--config', arg('xmrig-config.json'), '--no-color'], { cwd: plain ? path.dirname(exePath) : workDir, windowsHide: true, env });
    const route = routeFor(opts.coin, device, opts.algo, opts.port);
    attach(`XMRig (pid ${child.pid}) on ${device === 'gpu' ? 'NVIDIA GPU' : `${opts.threads} CPU threads`} (${route.label}) → ${route.name} ${route.tlsUrl ?? route.url}`);
    recheck(() => fs.readFileSync(cfgPath, 'utf8') === text); // every byte: two JSON readers can disagree on a doubled key
  }

  /**
   * 3 s after a launch: the engine files and XMRig's settings are still what BEAM started it with. Another program that
   * changed one in the moment between the check and the start gets the miner stopped.
   * shortcut: a program that also puts the original back within those 3 s isn't noticed; it already runs as this user.
   */
  function recheck(loginOk) {
    const started = child;
    setTimeout(() => {
      if (child !== started || !want) return;
      try {
        verify();
        let ok = true;
        try { ok = !loginOk || loginOk(); } catch { ok = false; }
        if (!ok) throw new Error('The mining settings file (which holds your payout address) was changed by another program right after BEAM wrote it. Scan this computer for malware before mining again.');
      } catch (err) { stop(`Stopped: ${err.message}`); }
    }, 3000).unref();
  }

  function launchSrb() {
    child = spawn(srbExePath, buildSrbArgs({ ...opts, device, logFile: arg('srbminer.log') }), { cwd: plain ? path.dirname(srbExePath) : workDir, windowsHide: true, env: engineEnv() });
    const route = routeFor(opts.coin, device, opts.algo, opts.port);
    attach(`SRBMiner-MULTI (pid ${child.pid}) on ${device === 'gpu' ? 'NVIDIA GPU' : `${opts.threads} CPU threads`} (${opts.algo}) → ${route.name} ${route.url}`);
  }

  function attach(what) {
    const started = child;
    started.on('error', err => { if (!started.pid && child === started) notStarted(err); });
    if (!started.pid) return; // couldn't start: 'error' follows
    fs.writeFileSync(pidFile, String(child.pid));
    startedAt = startedAt ?? new Date().toISOString();
    addLog(`[BEAM] Started ${what}`);
    let buf = '';
    const onData = d => {
      buf += d.toString();
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      for (const l of lines) {
        if (!l.trim()) continue;
        addLog(l);
        // Pool errors (e.g. a rejected payout address) look like: net  host:port error: "message", code: -1
        const poolErr = l.match(/\bnet\s+\S+ (?:DNS )?error: "(.+?)"/);
        if (/on battery power|can't resume while on battery/i.test(l)) batteryPaused = true;
        else if (/on AC power|\bresumed\b/i.test(l)) batteryPaused = false;
        if (poolErr) error = `Pool said: ${poolErr[1]}`;
        else if (/\baccepted\b/i.test(l)) error = null;
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', code => {
      addLog(`[BEAM] Miner exited (code ${code})`);
      child = null;
      api = null;
      fs.rmSync(pidFile, { force: true });
      if (!want) return;
      // Recover from crashes, but stop retrying if it keeps failing.
      const now = Date.now();
      restarts = restarts.filter(t => now - t < 10 * 60 * 1000);
      if (restarts.length >= 5) {
        want = false;
        error = error ?? `The miner crashed ${restarts.length} times in 10 minutes, so mining was stopped. Check the log below.`;
        onEvent('stopped');
        return;
      }
      restarts.push(now);
      const delay = [5, 15, 30, 60, 120][restarts.length - 1] * 1000;
      addLog(`[BEAM] Restarting in ${delay / 1000}s`);
      setTimeout(() => { if (want && !child) launch(); }, delay);
    });
  }

  function start({ address, worker, threads, algo = null, engineAlgo = null, port = null, srb = false, onBattery = false }) {
    const coin = coinFor(address);
    if (!coin && looksLikeBtc(address)) throw new Error('That Bitcoin address fails its checksum, so it has a typo or got cut off. Copy it again from Robinhood (Bitcoin network) and paste it whole. Mining to it would send your earnings to nobody.');
    if (!coin) throw new Error('That is not a Monero (XMR) or Bitcoin (BTC) receiving address. Paste the address exactly, with no spaces.');
    if (device === 'cpu' && (!Number.isInteger(threads) || threads < 1)) throw new Error('Thread count must be at least 1.');
    if (child) return;
    killStray();
    if (srb && !srbExePath) throw new Error('Install the GPU engines first (Download button above).');
    opts = { coin, address, worker: (worker || 'beam').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'beam', threads, algo, engineAlgo, port, srb, onBattery };
    batteryPaused = false;
    want = true;
    restarts = [];
    startedAt = null;
    launch();
    if (!want) return; // the pre-launch file check failed: launch() already reported why
    pollTimer ??= setInterval(poll, 5000);
    onEvent('started');
  }

  function stop(reason) {
    want = false;
    if (reason) { error = reason; addLog(`[BEAM] ${reason}`); }
    clearInterval(pollTimer);
    pollTimer = null;
    if (child) { addLog('[BEAM] Stopping the miner'); if (child.pid) child.kill(); }
    startedAt = null;
    stats = null;
    onEvent('stopped');
  }

  return {
    start, stop, killStray,
    pid: () => child?.pid ?? null,
    status: () => ({ running: Boolean(child) || want, want, startedAt, stats, error, paused: batteryPaused || stats?.paused ? (batteryPaused ? 'battery' : 'paused') : null, threads: opts?.threads ?? null, algo: opts?.algo ?? null, engine: opts?.srb ? 'SRBMiner-MULTI' : 'XMRig',
      pool: opts ? poolInfo(opts.coin, device, opts.algo, opts.port) : null, log: log.slice(-80) }),
  };
}

function poolInfo(coin, device = 'cpu', algo = null, port = null) {
  const { name, url, tlsUrl = null, label, fee, payout, dashboard, source } = routeFor(coin, device, algo, port);
  return { coin, name, url, tlsUrl, algorithm: label, fee, payout, dashboard, source };
}

module.exports = { endLeftovers, validBtc, createMiner, buildConfig, buildSrbArgs, routeFor, coinFor, poolInfo, POOLS };
