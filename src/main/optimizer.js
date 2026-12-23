// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 BEAM
//
// Picks the GPU algorithm that pays the most BTC per day on zpool for THIS card.
// Inputs: zpool's public /api/status (what each algorithm actually paid per unit of hashrate in
// the last 24 h) and this card's measured hashrate per algorithm (benchmarks.json, app data folder).
// It is deterministic and explainable; BEAM Intelligence (Phase 3) will read the same table to
// explain or override the choice, never to act on its own.

const fs = require('node:fs');
const path = require('node:path');

// Algorithms an NVIDIA card can mine on zpool with a verified engine. devFee = the engine's built-in fee.
const GPU_ALGOS = {
  kawpow:     { engine: 'xmrig-cuda', engineAlgo: 'kawpow',     devFee: 0.01 },
  evrprogpow: { engine: 'srbminer',   engineAlgo: 'evrprogpow', devFee: 0.0085 },
  meowpow:    { engine: 'srbminer',   engineAlgo: 'meowpow',    devFee: 0.0085 },
  yescrypt:   { engine: 'srbminer',   engineAlgo: 'yescrypt',   devFee: 0.0085 },
};
// Keys are zpool's algorithm names (case-sensitive in its API); engineAlgo is the engine's name for it.
// CPU: RandomX through unMineable (XMRig, paid in BTC) vs zpool CPU algorithms through SRBMiner.
const CPU_ALGOS = {
  randomx:      { engine: 'xmrig',    engineAlgo: 'rx/0',         devFee: 0.01 },
  yescrypt:     { engine: 'srbminer', engineAlgo: 'yescrypt',     devFee: 0.0085 },
  minotaurx:    { engine: 'srbminer', engineAlgo: 'minotaurx',    devFee: 0.0085 },
  yespowerR16:  { engine: 'srbminer', engineAlgo: 'yespowerr16',  devFee: 0.0085 },
  yespowerADVC: { engine: 'srbminer', engineAlgo: 'yespoweradvc', devFee: 0.0085 },
  yespowerURX:  { engine: 'srbminer', engineAlgo: 'yespowerurx',  devFee: 0 },
  rinhash:      { engine: 'srbminer', engineAlgo: 'rinhash',      devFee: 0.01 },
  yespowerTIDE: { engine: 'srbminer', engineAlgo: 'yespowertide', devFee: 0.0085 },
};

/**
 * RandomX pay in zpool's own shape (mBTC/day per MH/s), so it ranks alongside zpool's algorithms.
 * net: MoneroOcean /network/stats (difficulty, value = block reward in piconero). px: CoinGecko prices.
 * unMineable keeps 1% (its fee) and converts XMR to BTC.
 */
function randomxEntry(net, px) {
  if (!(Number(net.difficulty) > 0) || !Number.isFinite(Number(net.difficulty))) throw new Error('bad RandomX inputs');
  const nethash = Number(net.difficulty) / 120; // Monero targets one block per 120 s
  const xmrPerDay = 1e6 / nethash * 720 * Number(net.value) / 1e12;
  const mbtc = xmrPerDay * Number(px.monero.usd) / Number(px.bitcoin.usd) * 1000;
  if (!(mbtc > 0) || !Number.isFinite(mbtc)) throw new Error('bad RandomX inputs');
  return { port: null, mbtc_mh_factor: 1, actual_last24h: mbtc, estimate_current: mbtc, fees: 1, workers: 999999 };
}

const SWITCH_MARGIN = 1.10; // only switch for 10%+ more, so noise in pool stats doesn't cause constant restarts
const MIN_WORKERS = 5;      // ignore algorithms almost nobody mines: their 24 h numbers are luck, not pay

/**
 * Expected BTC per day for each algorithm we have a hashrate for.
 * status: zpool /api/status JSON. hashrates: { algo: H/s }. Returns rows sorted best first.
 */
function rank(status, hashrates, algos = GPU_ALGOS) {
  const rows = [];
  for (const [algo, def] of Object.entries(algos)) {
    const s = status[algo];
    const hs = hashrates[algo];
    if (!s || !hs) continue;
    // zpool quotes mBTC/day per (MH/s × mbtc_mh_factor). Prefer what was really paid over the optimistic live estimate.
    const perUnit = Number(s.actual_last24h) > 0 ? Number(s.actual_last24h) : Number(s.estimate_current) * 0.7;
    const units = hs / 1e6 / Number(s.mbtc_mh_factor || 1);
    const gross = units * perUnit / 1000; // BTC/day
    const net = gross * (1 - Number(s.fees || 0) / 100) * (1 - def.devFee);
    // A real PC earns far under 0.01 BTC a day: anything above (or NaN/Infinity) is a broken or spoofed pool figure.
    const sane = Number.isFinite(net) && net > 0 && net < 0.01;
    rows.push({ algo, ...def, port: s.port, workers: s.workers, hashrate: hs, btcPerDay: sane ? net : 0,
      usable: Number(s.workers) >= MIN_WORKERS && sane });
  }
  return rows.sort((a, b) => b.btcPerDay - a.btcPerDay);
}

/** The algorithm to mine now, given the current one: switches only when the best clearly beats it. */
function choose(rows, current) {
  const ok = rows.filter(r => r.usable);
  if (!ok.length) return null;
  const now = ok.find(r => r.algo === current);
  return now && ok[0].btcPerDay < now.btcPerDay * SWITCH_MARGIN ? now : ok[0];
}

/** True if the miner showed a speed in under a quarter of the minutes since the last check: crashing or stuck, not mining. */
const barelyRan = (good, ticks) => ticks >= 3 && good < ticks / 4;

/** algos without those marked as failing ({ algo: until }), unless that would leave nothing to mine. */
function withoutFailing(algos, failing, now = Date.now()) {
  const ok = Object.entries(algos).filter(([a]) => !(failing[a] > now));
  return ok.length ? Object.fromEntries(ok) : algos;
}

function createBenchmarks(dataDir, name = 'benchmarks.json') {
  const file = path.join(dataDir, name);
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
  return {
    all: () => read(),
    /** Keep a smoothed hashrate per algorithm (measured while really mining). */
    forget(algo) {
      const b = read();
      if (!(algo in b)) return;
      delete b[algo];
      fs.writeFileSync(file, JSON.stringify(b, null, 2));
    },
    record(algo, hs) {
      if (!(hs > 0)) return;
      const b = read();
      b[algo] = b[algo] ? Math.round(b[algo] * 0.7 + hs * 0.3) : Math.round(hs);
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(b, null, 2));
    },
  };
}

module.exports = { rank, choose, barelyRan, withoutFailing, createBenchmarks, randomxEntry, GPU_ALGOS, CPU_ALGOS, SWITCH_MARGIN };
