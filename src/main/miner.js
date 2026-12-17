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
const { spawn, execFileSync } = require('node:child_process');
const http = require('node:http');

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
    cpu: { ...XMR_ROUTE, url: 'gulf.moneroocean.stream:10128', algo: 'rx/0', label: 'RandomX' },
    gpu: { ...XMR_ROUTE, url: 'gulf.moneroocean.stream:10128', algo: 'kawpow', label: 'KawPow' },
  },
  BTC: {
    coin: 'BTC',
    address: /^[13][a-km-zA-HJ-NP-Z1-9]{25,34}$|^(bc1)[0-9A-Za-z]{39,59}$/,
    // CPU: RandomX earns about 2.4x what GhostRider does on this class of CPU (measured 2026-12-17), so BTC goes via unMineable.
    cpu: {
      name: 'unMineable', url: 'rx.unmineable.com:3333', algo: 'rx/0', label: 'RandomX',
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

/** device 'cpu': RandomX on `threads` CPU threads. device 'gpu': KawPow on NVIDIA through the CUDA plugin at `cudaLoader`. */
function buildConfig({ device = 'cpu', address, worker, threads, cudaLoader, port, token }) {
  const pool = POOLS[coinFor(address)];
  const gpu = device === 'gpu';
  const route = pool[device];
  return {
    autosave: false,
    background: false,
    colors: false,
    'donate-level': 1, // XMRig's minimum in official builds; goes to the XMRig developers, disclosed in the app
    'print-time': 30,
    http: { enabled: true, host: '127.0.0.1', port, 'access-token': token, restricted: true },
    cpu: gpu ? { enabled: false } : { enabled: true, 'huge-pages': true, priority: 1, rx: Array(threads).fill(-1) }, // priority 1 = below normal, keeps the PC responsive
    opencl: false,
    cuda: gpu ? { enabled: true, loader: cudaLoader } : false,
    'pause-on-battery': true,
    pools: [{ url: route.url, user: route.user(address, worker), pass: route.pass(worker), keepalive: true, tls: false, algo: route.algo }],
  };
}

function createMiner({ device = 'cpu', exePath, cudaLoader = null, workDir, onEvent = () => {} }) {
  let child = null;
  let want = false;      // user asked for mining to run
  let opts = null;
  let api = null;        // { port, token }
  let stats = null;
  let error = null;
  let startedAt = null;
  let restarts = [];
  let pollTimer = null;
  const log = [];
  const pidFile = path.join(workDir, 'xmrig.pid');

  const addLog = line => { log.push(line); if (log.length > 200) log.shift(); };

  /** Kill an XMRig we started in a previous session that outlived the app (e.g. after a crash). */
  function killStray() {
    try {
      const pid = Number(fs.readFileSync(pidFile, 'utf8'));
      const out = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true });
      if (/xmrig\.exe/i.test(out)) process.kill(pid);
    } catch { /* nothing to clean up */ }
    fs.rmSync(pidFile, { force: true });
  }

  async function poll() {
    if (!api) return;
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
        threads: opts.threads,
        uptime: j.uptime ?? 0,
        at: new Date().toISOString(),
      };
    } catch { /* XMRig still starting up */ }
  }

  function launch() {
    api = { port: 40000 + crypto.randomInt(20000), token: crypto.randomBytes(24).toString('hex') };
    const cfgPath = path.join(workDir, 'xmrig-config.json');
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(cfgPath, JSON.stringify(buildConfig({ ...opts, ...api, device, cudaLoader }), null, 2));
    error = null;
    stats = null;
    // The CUDA plugin's own DLLs (nvrtc) sit next to it; Windows only finds them through PATH.
    const env = cudaLoader ? { ...process.env, PATH: `${path.dirname(cudaLoader)};${process.env.PATH}` } : process.env;
    child = spawn(exePath, ['--config', cfgPath, '--no-color'], { cwd: path.dirname(exePath), windowsHide: true, env });
    fs.writeFileSync(pidFile, String(child.pid));
    startedAt = startedAt ?? new Date().toISOString();
    const route = POOLS[opts.coin][device];
    addLog(`[BEAM] Started XMRig (pid ${child.pid}) on ${device === 'gpu' ? 'NVIDIA GPU' : `${opts.threads} CPU threads`} (${route.label}) → ${route.name} ${route.url}`);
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
        if (poolErr) error = `Pool said: ${poolErr[1]}`;
        else if (/\baccepted \(/.test(l)) error = null;
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', code => {
      addLog(`[BEAM] XMRig exited (code ${code})`);
      child = null;
      api = null;
      fs.rmSync(pidFile, { force: true });
      if (!want) return;
      // Recover from crashes, but stop retrying if it keeps failing.
      const now = Date.now();
      restarts = restarts.filter(t => now - t < 10 * 60 * 1000);
      if (restarts.length >= 5) {
        want = false;
        error = error ?? `XMRig crashed ${restarts.length} times in 10 minutes, so mining was stopped. Check the log below.`;
        onEvent('stopped');
        return;
      }
      restarts.push(now);
      const delay = [5, 15, 30, 60, 120][restarts.length - 1] * 1000;
      addLog(`[BEAM] Restarting in ${delay / 1000}s`);
      setTimeout(() => { if (want && !child) launch(); }, delay);
    });
  }

  function start({ address, worker, threads }) {
    const coin = coinFor(address);
    if (!coin) throw new Error('That is not a Monero (XMR) or Bitcoin (BTC) receiving address. Paste the address exactly, with no spaces.');
    if (device === 'cpu' && (!Number.isInteger(threads) || threads < 1)) throw new Error('Thread count must be at least 1.');
    if (child) return;
    killStray();
    opts = { coin, address, worker: (worker || 'beam').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'beam', threads };
    want = true;
    restarts = [];
    startedAt = null;
    launch();
    pollTimer ??= setInterval(poll, 5000);
    onEvent('started');
  }

  function stop(reason) {
    want = false;
    if (reason) { error = reason; addLog(`[BEAM] ${reason}`); }
    clearInterval(pollTimer);
    pollTimer = null;
    if (child) { addLog('[BEAM] Stopping XMRig'); child.kill(); }
    startedAt = null;
    stats = null;
    onEvent('stopped');
  }

  return {
    start, stop, killStray,
    status: () => ({ running: Boolean(child) || want, want, startedAt, stats, error, threads: opts?.threads ?? null, pool: opts ? poolInfo(opts.coin, device) : null, log: log.slice(-80) }),
  };
}

function poolInfo(coin, device = 'cpu') {
  const { name, url, label, fee, payout, dashboard, source } = POOLS[coin][device];
  return { coin, name, url, algorithm: label, fee, payout, dashboard, source };
}

module.exports = { createMiner, buildConfig, coinFor, poolInfo, POOLS };
