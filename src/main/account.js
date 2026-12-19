// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 BEAM
//
// BEAM account: your receiving address + a password, with no server anywhere.
// - The password is stretched (scrypt) into a key on each PC. The password itself is never stored or sent;
//   the key is kept with Windows DPAPI like the Gemini key.
// - PCs in the same account find each other on the home network (UDP broadcast) and push their stats and history
//   to each other over HTTP, every message sealed with AES-256-GCM under that key. A PC without the password
//   can't read anything or be accepted; a message that fails authentication is dropped.
// - Pools publish speed and earnings per address for anyone, so that part (read in workers.js) can't be hidden
//   by any app. What the key protects is what BEAM Miner adds: temperatures, history, PC names and hardware.

const crypto = require('node:crypto');
const dgram = require('node:dgram');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createHistory } = require('./history');

const UDP_PORT = 47821;
const MAGIC = Buffer.from('BEAM1');
const MAX_BODY = 4 * 1024 * 1024;
const ONLINE_MS = 90 * 1000;
const MAX_SKEW_MS = 10 * 60 * 1000;

/** scrypt(password, address): ~100 ms on purpose, so guessing passwords offline is slow. */
function deriveKey(address, password) {
  return crypto.scryptSync(String(password), `beam-miner-account:${address}`, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}
const tag = (key, label) => crypto.createHmac('sha256', key).update(label).digest().subarray(0, 8);
/** Lets a PC notice "same address, different password" on the network without revealing the address to anyone who doesn't know it. */
const addressTag = address => crypto.createHash('sha256').update(`beam-miner-address:${address}`).digest().subarray(0, 8);

function seal(key, obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(JSON.stringify(obj)), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]);
}
/** Returns the object, or null if the message was not sealed with this key (or was changed on the way). */
function open(key, buf) {
  try {
    if (buf.length < 29) return null;
    const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8'));
  } catch { return null; }
}

/**
 * opts: dataDir, secrets (DPAPI store), getRecord() -> this PC's public-to-the-account record,
 * readOwnHistory(sinceMs), diag(msg). Test-only: bindHost, udpPort, announceTo [{host, port}].
 */
function createAccount(opts) {
  const { dataDir, secrets, getRecord, readOwnHistory, diag = () => {} } = opts;
  const file = path.join(dataDir, 'account.json');
  const peerDir = path.join(dataDir, 'peers');
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
  const write = s => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(s, null, 2)); };
  let state = read(); // { address, joinedAt, blocked: [deviceId], peers: { id: { record, ip, port, seen, ack, joinedAt } } }
  let key = null, acctTag = null, udp = null, server = null, port = null, timer = null;
  const strangers = new Map(); // ip -> last seen: same address, different password
  const histories = new Map();
  const historyOf = id => {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('bad device id');
    if (!histories.has(id)) histories.set(id, createHistory(path.join(peerDir, `${id}.jsonl`)));
    return histories.get(id);
  };
  const save = () => write(state);
  const me = () => getRecord().id;

  function loadKey() {
    const hex = secrets.get('accountKey');
    if (!state || !hex) return false;
    key = Buffer.from(hex, 'hex'); acctTag = tag(key, 'account');
    return true;
  }

  // ---- Receiving ----
  function onAnnounce(msg, rinfo) {
    if (msg.length < 21 || !msg.subarray(0, 5).equals(MAGIC)) return;
    if (!msg.subarray(5, 13).equals(acctTag)) {
      if (msg.subarray(13, 21).equals(addressTag(state.address))) strangers.set(rinfo.address, Date.now());
      return;
    }
    const a = open(key, msg.subarray(21));
    if (!a || a.dev === me() || state.blocked.includes(a.dev) || !Number.isInteger(a.port)) return;
    if (Math.abs(Date.now() - Number(a.t)) > MAX_SKEW_MS) return;
    const p = state.peers[a.dev] ??= { joinedAt: new Date().toISOString(), ack: 0 };
    const isNew = !p.seen;
    Object.assign(p, { ip: rinfo.address, port: a.port, seen: Date.now(), name: String(a.name || '').slice(0, 64) });
    if (isNew) { diag(`account: found your PC "${p.name}" on the home network`); save(); push(a.dev).catch(() => {}); }
  }

  function handleSync(body) {
    const m = open(key, body);
    if (!m || typeof m.from !== 'string' || m.from === me() || state.blocked.includes(m.from)) return null;
    if (Math.abs(Date.now() - Number(m.t)) > MAX_SKEW_MS) return null; // an old message replayed later
    const p = state.peers[m.from] ??= { joinedAt: new Date().toISOString(), ack: 0 };
    if (m.record && typeof m.record === 'object') p.record = { ...m.record, id: m.from };
    p.seen = Date.now();
    const h = historyOf(m.from);
    const last = h.read(0).at(-1)?.t ?? 0;
    let added = 0;
    for (const s of Array.isArray(m.samples) ? m.samples : []) if (Number(s?.t) > last) { h.append(s); added++; }
    save();
    return { ok: true, have: added ? m.samples.at(-1).t : last };
  }

  // ---- Sending ----
  function announce() {
    if (!udp || !port) return;
    const body = seal(key, { dev: me(), name: getRecord().name, port, t: Date.now() });
    const pkt = Buffer.concat([MAGIC, acctTag, addressTag(state.address), body]);
    for (const to of opts.announceTo ?? [{ host: '255.255.255.255', port: UDP_PORT }]) udp.send(pkt, to.port, to.host, () => {});
  }

  function post(p, buf) {
    return new Promise((resolve, reject) => {
      const req = http.request({ host: p.ip, port: p.port, method: 'POST', path: '/v1/sync', timeout: 15000,
        headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': buf.length } }, res => {
        const chunks = []; let size = 0;
        res.on('data', c => { size += c.length; if (size > MAX_BODY) req.destroy(); else chunks.push(c); });
        res.on('end', () => resolve(Buffer.concat(chunks)));
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
      req.end(buf);
    });
  }

  /** Send this PC's record and any history the peer doesn't have yet (at most 30 days on the first sync). */
  async function push(id) {
    const p = state.peers[id];
    if (!key || !p?.ip || Date.now() - (p.seen || 0) > ONLINE_MS) return;
    const since = Math.max(p.ack || 0, Date.now() - 30 * 864e5);
    const samples = readOwnHistory(since + 1).slice(-9000);
    const reply = open(key, await post(p, seal(key, { from: me(), t: Date.now(), record: getRecord(), samples })));
    if (!reply?.ok) throw new Error('peer did not accept');
    p.ack = Math.max(p.ack || 0, Number(reply.have) || 0);
    save();
  }
  const pushAll = () => !server ? Promise.resolve([]) : Promise.allSettled(Object.keys(state?.peers || {}).map(id => push(id).catch(err => diag(`account: sync to ${state.peers[id]?.name || id} failed: ${err.message}`))));

  // ---- Lifecycle ----
  // Network linking is opt-in (state.lan): a signed-in PC with it off opens no ports and sends nothing on the network.
  function start() {
    if (!loadKey() || server || !state?.lan) return;
    server = http.createServer((req, res) => {
      if (req.method !== 'POST' || req.url !== '/v1/sync') { res.writeHead(404).end(); return; }
      const chunks = []; let size = 0;
      req.on('data', c => { size += c.length; if (size > MAX_BODY) { res.writeHead(413).end(); req.destroy(); } else chunks.push(c); });
      req.on('end', () => {
        if (res.writableEnded) return;
        let r = null;
        try { r = handleSync(Buffer.concat(chunks)); } catch (err) { diag(`account: bad sync message: ${err.message}`); }
        if (!r) { res.writeHead(403).end(); return; } // not our account: say nothing more
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(seal(key, r));
      });
    });
    server.listen(0, opts.bindHost ?? '0.0.0.0', () => { port = server.address().port; announce(); });
    udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    udp.on('message', (m, r) => { try { onAnnounce(m, r); } catch { /* ignore junk */ } });
    udp.on('error', err => diag(`account: network discovery error: ${err.message}`));
    udp.bind(opts.udpPort ?? UDP_PORT, opts.bindHost, () => { try { udp.setBroadcast(true); } catch { /* loopback tests */ } });
    timer = setInterval(announce, 30 * 1000);
  }
  function stop() {
    clearInterval(timer); timer = null;
    try { udp?.close(); } catch { /* already closed */ }
    server?.close(); udp = server = null; port = null;
  }

  function join(address, password) {
    if (String(password || '').length < 8) throw new Error('Use a password of at least 8 characters.');
    const k = deriveKey(address, password);
    stop();
    if (state?.address !== address || secrets.get('accountKey') !== k.toString('hex')) {
      state = { address, joinedAt: new Date().toISOString(), blocked: [], peers: {}, lan: false }; // a different account: forget old PCs
      fs.rmSync(peerDir, { recursive: true, force: true }); histories.clear();
    }
    secrets.set('accountKey', k.toString('hex'));
    save();
    start();
    return status();
  }
  function leave() {
    stop();
    secrets.clear('accountKey');
    fs.rmSync(peerDir, { recursive: true, force: true }); histories.clear();
    try { fs.rmSync(file); } catch { /* already gone */ }
    state = null; key = null;
  }
  /** Removes a PC from this account on this PC: its data is deleted and its messages are ignored from now on. */
  function block(id) {
    if (!state) return;
    if (!state.blocked.includes(id)) state.blocked.push(id);
    delete state.peers[id];
    histories.delete(id);
    try { fs.rmSync(path.join(peerDir, `${id}.jsonl`)); } catch { /* none */ }
    save();
  }
  function setLan(on) {
    if (!state) return;
    state.lan = Boolean(on); save();
    if (state.lan) start(); else stop();
  }
  function unblock(id) { if (state) { state.blocked = state.blocked.filter(x => x !== id); save(); } }

  function status() {
    if (!state) return { joined: false };
    const now = Date.now();
    for (const [ip, t] of strangers) if (now - t > 10 * 60 * 1000) strangers.delete(ip);
    return {
      joined: Boolean(key), address: state.address, joinedAt: state.joinedAt, lan: Boolean(state.lan), listening: Boolean(port), blocked: state.blocked,
      strangers: strangers.size,
      peers: Object.entries(state.peers).map(([id, p]) => ({ id, name: p.record?.name || p.name || 'Unnamed PC', online: now - (p.seen || 0) < ONLINE_MS,
        seen: p.seen || null, joinedAt: p.joinedAt, record: p.record || null })),
    };
  }
  const peerHistory = (id, sinceMs) => historyOf(id).read(sinceMs);

  return { join, leave, start, stop, status, block, unblock, setLan, pushAll, announce, peerHistory, get port() { return port; } };
}

module.exports = { createAccount, deriveKey, seal, open, UDP_PORT };
