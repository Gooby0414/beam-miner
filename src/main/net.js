// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 BEAM
//
// The ONLY way the main process talks to the internet. Every request (and every redirect hop)
// is checked against an HTTPS host allowlist and recorded in the log shown on the Transparency page.
// Adding a host here must be matched by an entry in docs/TRANSPARENCY.md.

const ALLOWED_HOSTS = new Set([
  'api.github.com',                        // release metadata for updates
  'github.com',                            // release downloads (redirects to the asset hosts below)
  'objects.githubusercontent.com',         // GitHub release asset storage
  'release-assets.githubusercontent.com',  // GitHub release asset storage (newer host)
  'api.unminable.com',                     // your BTC CPU balance (only your receiving address is sent)
  'zpool.ca',                              // your BTC GPU balance (only your receiving address is sent)
  'api.moneroocean.stream',                // your XMR balance (only your receiving address is sent)
  'api.coingecko.com',                     // BTC/XMR price in USD for the earnings card
  'generativelanguage.googleapis.com',     // BEAM Intelligence: Gemini, only when you ask it something, with your own key
]);

const log = []; // { at, method, url, purpose, action, status? }

function record(entry) {
  log.push({ at: new Date().toISOString(), ...entry });
  if (log.length > 500) log.shift();
}

/** Strip query strings (GitHub's signed download URLs carry tokens) before logging. */
const clean = u => { const x = new URL(u); return `${x.origin}${x.pathname}`; };

function isAllowed(url) {
  const u = new URL(url);
  return u.protocol === 'https:' && ALLOWED_HOSTS.has(u.hostname);
}

const MAX_TEXT = 4 * 1024 * 1024;

/** timeoutMs limits the whole request; stallMs (big downloads) only the time without any data, so a slow line still finishes. */
async function request(url, { purpose, accept = '*/*', timeoutMs = 30000, stallMs = 0, method = 'GET', headers = {}, body } = {}) {
  let current = url;
  for (let hop = 0; hop < 6; hop++) {
    if (!isAllowed(current)) {
      record({ method, url: clean(current), purpose, action: 'blocked' });
      throw new Error(`Blocked connection to a host that is not on the allowlist: ${new URL(current).hostname}`);
    }
    const ctl = new AbortController();
    let timer = null;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => ctl.abort(new Error('The download stopped responding.')), stallMs); };
    if (stallMs) alive();
    const res = await fetch(current, {
      redirect: 'manual', method, body,
      headers: { ...headers, 'User-Agent': 'BEAM-Miner', Accept: accept },
      signal: stallMs ? ctl.signal : AbortSignal.timeout(timeoutMs),
    }).catch(err => { clearTimeout(timer); throw err; });
    record({ method, url: clean(current), purpose, action: 'allowed', status: res.status });
    if (method === 'GET' && [301, 302, 303, 307, 308].includes(res.status)) {
      const next = new URL(res.headers.get('location'), current);
      if (next.origin !== new URL(current).origin) headers = {}; // an API key goes only to the site it was meant for
      current = next.href;
      clearTimeout(timer);
      continue;
    }
    if (stallMs && res.ok && res.body) {
      const body = res.body;
      Object.defineProperty(res, 'body', { value: ReadableStream.from((async function* () { try { for await (const c of body) { alive(); yield c; } } finally { clearTimeout(timer); } })()) });
    } else clearTimeout(timer);
    // API answers are read with a size cap, so a broken or hostile server can't make the app buffer gigabytes.
    // Downloads (engines, updates) stream res.body and are checked against their SHA-256 instead.
    const capped = async () => {
      if (Number(res.headers.get('content-length') || 0) > MAX_TEXT) throw new Error(`${new URL(current).hostname} sent too much data`);
      const chunks = []; let size = 0;
      for await (const c of res.body ?? []) { size += c.length; if (size > MAX_TEXT) throw new Error(`${new URL(current).hostname} sent too much data`); chunks.push(c); }
      return Buffer.concat(chunks).toString('utf8');
    };
    res.text = capped;
    res.json = async () => JSON.parse(await capped());
    return res;
  }
  throw new Error('Too many redirects');
}

module.exports = { request, record, log, isAllowed, ALLOWED_HOSTS };
