// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 BEAM
//
// Earnings live at the pools, tied to the receiving address, so no app update, reinstall or
// future BEAM account can lose them. This module asks each pool's public API what that address
// has waiting and has been paid, and keeps a local ledger (earnings.json in the app data folder,
// which updates never touch) so the last good numbers survive a pool being down.

const fs = require('node:fs');
const path = require('node:path');
const net = require('./net');

const num = v => Number(v) || 0;

async function json(url, purpose) {
  const res = await net.request(url, { purpose, accept: 'application/json', timeoutMs: 20000 });
  if (!res.ok) throw new Error(`${new URL(url).hostname} answered ${res.status}`);
  return res.json();
}

/** Each source returns { name, pending, paid, last24h, threshold, dashboard } in the payout coin. */
const SOURCES = {
  BTC: [
    async address => {
      const a = (await json(`https://api.unminable.com/v4/address/${address}?coin=BTC`, 'unMineable balance (RandomX earnings)')).data;
      const s = a?.uuid ? (await json(`https://api.unminable.com/v4/account/${a.uuid}/stats`, 'unMineable totals (RandomX earnings)')).data : null;
      return { name: 'unMineable (RandomX)', pending: num(a?.balance), paid: num(s?.paid), last24h: num(s?.rewarded?.past_24h), threshold: num(a?.payment_threshold) || 0.00075, dashboard: 'https://unmineable.com/' };
    },
    async address => {
      const z = await json(`https://zpool.ca/api/wallet?address=${address}`, 'zpool balance');
      // unsold = coins mined but not yet exchanged to BTC: zpool's estimate, which can go down when they're sold.
      return { name: 'zpool', pending: num(z.unpaid) + num(z.unsold), unconfirmed: num(z.unsold), paid: num(z.paidtotal), last24h: null, threshold: 0.00075, dashboard: 'https://zpool.ca/wallet' };
    },
  ],
  XMR: [
    async address => {
      const m = await json(`https://api.moneroocean.stream/miner/${address}/stats`, 'MoneroOcean balance');
      return { name: 'MoneroOcean', pending: num(m.amtDue) / 1e12, paid: num(m.amtPaid) / 1e12, last24h: null, threshold: 0.003, dashboard: 'https://moneroocean.stream/' };
    },
  ],
};

async function usdPrice(coin) {
  const id = { BTC: 'bitcoin', XMR: 'monero' }[coin];
  try { return num((await json(`https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=usd`, `${coin} price in USD`))[id]?.usd) || null; }
  catch { return null; }
}

function createEarnings(dataDir, coinFor) {
  const file = path.join(dataDir, 'earnings.json');
  const read = () => {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch { return {}; }
    try { const d = JSON.parse(raw); return d && typeof d === 'object' && !Array.isArray(d) ? d : {}; } catch {
      try { fs.renameSync(file, `${file}.corrupt-${Date.now()}`); } catch { /* leave it */ } // keep the damaged ledger, don't overwrite it
      return {};
    }
  };

  /** Last saved snapshot for this address (shown instantly, before the pools answer). */
  const cached = address => read()[address] || null;

  async function refresh(address) {
    const coin = coinFor(address);
    if (!coin) throw new Error('Enter a BTC or XMR receiving address first.');
    const [results, usd] = await Promise.all([Promise.allSettled(SOURCES[coin].map(f => f(address))), usdPrice(coin)]);
    const ledger = read();
    const prev = ledger[address] || { firstSeen: new Date().toISOString(), lifetime: 0, sources: [] };
    // A pool figure that isn't a sane amount (negative, NaN, 10+ coins) is treated like a pool that's down,
    // because lifetime below only ever goes up and one bad answer would stick forever.
    const sane = v => v == null || (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 10);
    const sources = results.map((r, i) => r.status === 'fulfilled' && ['pending', 'paid', 'unconfirmed'].every(k => sane(r.value?.[k])) ? r.value
      : { ...(prev.sources[i] || {}), error: r.status === 'fulfilled' ? 'the pool sent numbers that make no sense; kept the last good ones' : String(r.reason?.message || r.reason) }); // keep last good numbers if a pool is down
    const pending = sources.reduce((t, s) => t + num(s.pending), 0);
    const paid = sources.reduce((t, s) => t + num(s.paid), 0);
    const unconfirmed = sources.reduce((t, s) => t + num(s.unconfirmed), 0);
    const confirmed = pending - unconfirmed;
    const entry = { ...prev, coin, updated: new Date().toISOString(), sources, pending, paid,
      // Lifetime counts only confirmed coins (zpool's unsold estimate can shrink), so it never goes down.
      lifetime: Math.max(num(prev.confirmedLifetime), confirmed + paid), confirmedLifetime: Math.max(num(prev.confirmedLifetime), confirmed + paid), unconfirmed, usd: usd || prev.usd || null };
    ledger[address] = entry;
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(ledger, null, 2));
    fs.renameSync(`${file}.tmp`, file); // a crash mid-save never leaves half a ledger
    return entry;
  }

  return { cached, refresh, file };
}

module.exports = { createEarnings };
