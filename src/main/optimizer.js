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
    rows.push({ algo, ...def, port: s.port, workers: s.workers, hashrate: hs, btcPerDay: net,
      usable: Number(s.workers) >= MIN_WORKERS && net > 0 });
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

function createBenchmarks(dataDir) {
  const file = path.join(dataDir, 'benchmarks.json');
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
  return {
    all: () => read(),
    /** Keep a smoothed hashrate per algorithm (measured while really mining). */
    record(algo, hs) {
      if (!(hs > 0)) return;
      const b = read();
      b[algo] = b[algo] ? Math.round(b[algo] * 0.7 + hs * 0.3) : Math.round(hs);
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(b, null, 2));
    },
  };
}

module.exports = { rank, choose, createBenchmarks, GPU_ALGOS, SWITCH_MARGIN };
