// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 BEAM
//
// Every PC mining to your address, as the pools see it: each pool reports speed per worker name, and BEAM Miner
// names workers "<worker>" (XMRig) or "<worker>-cpu" / "<worker>-gpu" (SRBMiner). This works anywhere, not just
// on the home network, but it is only what the pools publish (no temperatures or history) and anyone with the
// address can read it on the pools' own sites.

const net = require('./net');
const { GPU_ALGOS } = require('./optimizer');

const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
async function json(url, purpose) {
  const res = await net.request(url, { purpose, accept: 'application/json', timeoutMs: 20000 });
  if (!res.ok) throw new Error(`${new URL(url).hostname} answered ${res.status}`);
  return res.json();
}

/** "BEAMMinerOG-gpu" -> { worker: "BEAMMinerOG", device: "gpu" }. A name without a suffix is XMRig: GPU on zpool (KawPow), CPU elsewhere. */
function splitWorker(id, algo, pool) {
  const m = String(id || '').match(/^(.*?)-(cpu|gpu)$/i);
  if (m) return { worker: m[1], device: m[2].toLowerCase() };
  return { worker: String(id || 'unnamed'), device: pool === 'zpool' && GPU_ALGOS[algo] ? 'gpu' : 'cpu' };
}
// Anyone can mine to an address under any name, so pool names are untrusted: keep only names BEAM could have set.
const goodName = w => /^[A-Za-z0-9_-]{1,32}$/.test(w.worker) && /^[A-Za-z0-9_./-]{1,24}$/.test(w.algo) && w.hs < 1e15;

/** zpool's walletEx lists connected miners; ID comes from the "ID=" in the password, hashrate is in H/s. */
function parseZpool(z) {
  return (Array.isArray(z?.miners) ? z.miners : []).map(m => {
    const id = m.ID || String(m.password || '').match(/ID=([^,]+)/)?.[1] || '';
    const algo = String(m.algo || '');
    return { ...splitWorker(id, algo, 'zpool'), algo, hs: num(m.accepted), pool: 'zpool' };
  }).filter(w => w.hs > 0 && goodName(w));
}

/** unMineable groups workers by algorithm; field names have varied, so read the common ones. */
function parseUnmineable(d) {
  const out = [];
  for (const [algo, group] of Object.entries(d || {})) {
    for (const w of Array.isArray(group?.workers) ? group.workers : []) {
      if (w.online === false) continue;
      const hs = num(w.chr ?? w.hr ?? w.rhr ?? w.hashrate);
      if (hs > 0 && goodName({ worker: splitWorker(w.name ?? w.worker, algo).worker, algo, hs })) out.push({ ...splitWorker(w.name ?? w.worker, algo, 'unmineable'), algo, hs, pool: 'unMineable' });
    }
  }
  return out;
}

const MAX_WORKERS = 24;
/** At most 24 workers: your own PCs' names first, then the fastest (anyone can mine to an address under made-up names). */
function topWorkers(list, known = []) {
  const mine = new Set(known.map(k => String(k).toLowerCase()));
  return [...list].sort((a, b) => mine.has(b.worker.toLowerCase()) - mine.has(a.worker.toLowerCase()) || b.hs - a.hs).slice(0, MAX_WORKERS);
}

/** All workers for a BTC address, merged per worker + device. Pools that fail are skipped (listed in errors). known: names of your own PCs. */
async function poolWorkers(address, known = []) {
  const errors = [];
  const [z, u] = await Promise.all([
    json(`https://zpool.ca/api/walletEx?address=${address}`, 'zpool: which of your PCs are mining (per worker)').then(parseZpool).catch(e => { errors.push(`zpool: ${e.message}`); return []; }),
    (async () => {
      const a = (await json(`https://api.unminable.com/v4/address/${address}?coin=BTC`, 'unMineable account id')).data;
      return a?.uuid ? parseUnmineable((await json(`https://api.unminable.com/v4/account/${a.uuid}/workers`, 'unMineable: which of your PCs are mining (per worker)')).data) : [];
    })().catch(e => { errors.push(`unMineable: ${e.message}`); return []; }),
  ]);
  const merged = Object.create(null);
  for (const w of [...z, ...u]) {
    const k = `${w.worker}|${w.device}`;
    if (!merged[k] || w.hs > merged[k].hs) merged[k] = w;
  }
  return { workers: topWorkers(Object.values(merged), known), errors, at: Date.now() };
}

module.exports = { poolWorkers, topWorkers, parseZpool, parseUnmineable, splitWorker };
