// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 BEAM
//
// BEAM account: your receiving address + a password, with no server anywhere.
// - The password is stretched (scrypt, ~128 MB and a few hundred ms) into a key on each PC. The password itself is never
//   stored or sent; the key is kept with Windows DPAPI like the Gemini key.
// - PCs in the same account find each other on the home network (UDP broadcast) and push their stats and history
//   to each other over HTTP, every message sealed with AES-256-GCM. A PC without the password can't read anything or be
//   accepted; a message that fails authentication, is replayed, is too old or comes from outside the local network is dropped.
// - Everything a peer sends is checked and trimmed before it's stored or shown (ids, names, numbers, sizes, times).
// - Honest limit: anything encrypted with a password-derived key lets someone who records it try passwords offline.
//   That's why the password must be long and the key stretching is deliberately expensive.
// - Pools publish speed and earnings per address for anyone, so that part (read in workers.js) can't be hidden
//   by any app. What the key protects is what BEAM Miner adds: temperatures, history, PC names and hardware.

const crypto = require('node:crypto');
const dgram = require('node:dgram');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHistory } = require('./history');

const UDP_PORT = 47821;
const MAGIC = Buffer.from('BEAM2');
const KDF = 2; // accounts signed in before v0.5.2 (KDF 1) keep working on their own PC but must sign in again to link PCs
const MAX_BODY = 2 * 1024 * 1024;
const MAX_SAMPLES = 9000;
const MAX_PEERS = 32;
const MAX_PEER_FILE = 2 * 1024 * 1024; // each PC's own share (about 45 days), oldest samples dropped first: 32 PCs = 64 MB, and no PC can use up another's
const PEER_EXPIRY_MS = 30 * 864e5; // a PC not seen for 30 days is forgotten (it comes back by itself if it's real)
const ONLINE_MS = 90 * 1000;
const MAX_SKEW_MS = 10 * 60 * 1000;
const MAX_AHEAD_MS = 60 * 1000; // settings and samples dated further ahead than this wait until their time comes
const ANNOUNCE_BYTES = 1024; // every announce is this long inside, whatever the PC is called
const BUCKET_MS = 10 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/; // lower case only (randomUUID), so a blocked id can't come back in capitals
const isId = id => typeof id === 'string' && UUID.test(id);

/** scrypt(password, address), memory-hard on purpose (128 MB, ~0.3-0.5 s) so guessing passwords offline is slow and costly. */
function deriveKey(address, password) {
  return crypto.scryptSync(String(password), `beam-miner-account:${address}`, 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 });
}
/** Separate keys for encryption and for the discovery tag, from the one stretched key. */
const subkey = (root, label) => Buffer.from(crypto.hkdfSync('sha256', root, Buffer.alloc(0), `beam-miner-${label}`, 32));
const bucket = t => Math.floor(t / BUCKET_MS);
// Both tags change every 10 minutes, so a PC can't be followed from network to network by a fixed tag.
const accountTag = (mac, b) => crypto.createHmac('sha256', mac).update(`announce:${b}`).digest().subarray(0, 8);

/** Why a password is too weak, or null. Long passwords matter most: see the honest limit above. */
function passwordProblem(password, address = '') {
  const p = String(password || '');
  if (p.length < 14) return 'Use at least 14 characters (a few random words works well).';
  const types = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter(r => r.test(p)).length;
  if (types < 2 && p.length < 20) return 'Mix in numbers, capitals or symbols, or use 20+ characters.';
  if (new Set(p).size < 6) return 'Too many repeated characters.';
  const low = p.toLowerCase();
  if (['password', '123456', 'qwerty', 'letmein', 'bitcoin', 'beamminer', 'abcdef'].some(w => low.includes(w))) return 'That contains a very common password. Pick something less guessable.';
  if (address && low.includes(String(address).toLowerCase().slice(0, 10))) return "Don't use your address in the password.";
  return null;
}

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
    const v = JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch { return null; }
}

/** The broadcast address of an adapter's network: 192.168.1.20 / 255.255.255.0 -> 192.168.1.255. */
const broadcastOf = (ip, mask) => { const m = mask.split('.').map(Number); return ip.split('.').map((x, i) => (Number(x) | (~m[i] & 255))).join('.'); };

/** The network an address is in: 192.168.5.20 on a /22 -> "192.168.4.0/22". Never wider than /16, so a VPN's 10.0.0.0/8 can't make every 10.x network home. */
const netOf = (ip, bits) => {
  const b = Math.max(16, Math.min(32, Number(bits))), size = 2 ** (32 - b), n = Math.floor(ip.split('.').reduce((t, x) => t * 256 + Number(x), 0) / size) * size;
  return `${[24, 16, 8, 0].map(s => Math.floor(n / 2 ** s) % 256).join('.')}/${b}`;
};
const maskBits = mask => mask.split('.').reduce((n, x) => n + Number(x).toString(2).replace(/0/g, '').length, 0);
const inNet = (ip, net) => netOf(ip, net.split('/')[1]) === net;

/** Home and link-local addresses only: BEAM never syncs with, or connects to, anything on the internet. */
function isLocalIp(ip) {
  const a = String(ip || '').replace(/^::ffff:/i, '');
  const m = a.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (m) {
    const [x, y] = [Number(m[1]), Number(m[2])];
    return x === 10 || x === 127 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 169 && y === 254);
  }
  return /^(::1$|fe[89ab][0-9a-f]:|f[cd][0-9a-f]{2}:)/i.test(a);
}

// ---- Checking what other PCs send (they may be on a hostile network, or be a PC that knows the password) ----
const CTRL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
const text = (v, n) => (typeof v === 'string' ? v.replace(CTRL, '').trim().slice(0, n) : '');
const num = (v, max) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : null);
const workerName = v => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(v) ? v : null);
function cleanDevice(d) {
  if (!d || typeof d !== 'object') return null;
  return { algo: typeof d.algo === 'string' && /^[A-Za-z0-9_./-]{1,24}$/.test(d.algo) ? d.algo : null,
    hs: d.hs > 0 && d.hs < 1 ? null : num(d.hs, 1e15), sats: num(d.sats, 1e8), tempC: num(d.tempC, 150), w: num(d.w, 5000) };
}
function cleanRecord(r, id) {
  if (!r || typeof r !== 'object') return null;
  const hw = r.hardware && typeof r.hardware === 'object' ? r.hardware : null;
  return { id, name: text(r.name, 64) || 'Unnamed PC', worker: workerName(r.worker), version: text(r.version, 24), updated: num(r.updated, 1e14),
    now: { cpu: cleanDevice(r.now?.cpu), gpu: cleanDevice(r.now?.gpu) },
    hardware: hw ? { cpu: text(hw.cpu, 80), cpuThreads: num(hw.cpuThreads, 4096), gpus: Array.isArray(hw.gpus) ? hw.gpus.slice(0, 8).map(g => text(g, 80)) : [] } : null };
}
function cleanSample(s, now) {
  const t = s?.t;
  if (typeof t !== 'number' || !Number.isFinite(t) || t > now + MAX_AHEAD_MS || t < now - 31 * 864e5) return null;
  return { t, cpu: cleanDevice(s.cpu), gpu: cleanDevice(s.gpu), life: num(s.life, 1e12), pend: num(s.pend, 1e12) };
}

/**
 * opts: dataDir, secrets (DPAPI store), getRecord() -> this PC's public-to-the-account record,
 * readOwnHistory(sinceMs), diag(msg).
 * Account-wide settings: getShared() -> { settings, gemini } and applyShared(shared) -> true if applied.
 * The newest change wins (sharedAt for settings, keyAt for the Gemini key, so a settings change can't wipe a key); never written to the peer files. Test-only: bindHost, udpPort, announceTo [{host, port}], allowAnyIp.
 */
function createAccount(opts) {
  const { dataDir, secrets, getRecord, readOwnHistory, diag = () => {} } = opts;
  const file = path.join(dataDir, 'account.json');
  const peerDir = path.join(dataDir, 'peers');
  const localOk = ip => opts.allowAnyIp || isLocalIp(ip);
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
  const write = s => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(`${file}.tmp`, JSON.stringify(s, null, 2)); fs.renameSync(`${file}.tmp`, file); }; // a crash mid-save never leaves half a file
  /** account.json can be edited by hand or damaged: rebuild it from the parts that check out. */
  function loadState() {
    const s = read();
    if (!s || typeof s !== 'object' || typeof s.address !== 'string') return null;
    const peers = Object.create(null);
    for (const [id, p] of Object.entries(s.peers && typeof s.peers === 'object' ? s.peers : {})) {
      if (!isId(id) || !p || typeof p !== 'object') continue;
      peers[id] = { joinedAt: text(p.joinedAt, 40), ack: num(p.ack, Date.now()) ?? 0, last: num(p.last, Date.now() + MAX_SKEW_MS) ?? 0, slot: isId(p.slot) ? p.slot : crypto.randomUUID(), theirSlot: isId(p.theirSlot) ? p.theirSlot : null,
        seen: num(p.seen, 1e14), linked: p.linked === true, ip: typeof p.ip === 'string' && isLocalIp(p.ip) ? p.ip : null, port: Number.isInteger(p.port) ? p.port : null,
        name: text(p.name, 64), record: cleanRecord(p.record, id) };
    }
    return { address: s.address, joinedAt: text(s.joinedAt, 40), sharedAt: Math.min(num(s.sharedAt, 1e14) ?? 0, Date.now()), keyAt: Math.min(num(s.keyAt, 1e14) ?? 0, Date.now()), kdf: s.kdf === KDF ? KDF : 1, lan: s.kdf === KDF ? s.lan !== false : true, // linking is on by default; only a choice made since v0.5.2 turns it off
      blocked: Array.isArray(s.blocked) ? s.blocked.filter(isId) : [], homeNets: Array.isArray(s.homeNets) ? s.homeNets.map(n => (/^\d+\.\d+\.\d+$/.test(n) ? `${n}.0/24` : n)).filter(n => /^\d+\.\d+\.\d+\.\d+\/\d+$/.test(n)).slice(-8) : [], peers,
      lastSyncAt: num(s.lastSyncAt, Date.now()) ?? (Array.isArray(s.homeNets) && s.homeNets.length ? Date.now() : 0) }; // 0.6.4 had no lastSyncAt
  }
  let state = loadState();
  let encKey = null, macKey = null, udp = null, server = null, port = null, timer = null;
  const pushing = new Set(); // PCs being synced right now
  const seenIv = new Map(); // replay cache: message IV -> expiry
  const rates = new Map(); // device id -> { n, from }: accepted messages per minute
  let startedAt = Date.now(), newPeers = [];
  const histories = new Map();
  const historyOf = id => {
    if (!isId(id)) throw new Error('bad device id');
    if (!histories.has(id)) histories.set(id, createHistory(path.join(peerDir, `${id}.jsonl`)));
    return histories.get(id);
  };
  const save = () => write(state);
  const me = () => getRecord().id;

  function loadKey() {
    let hex = null;
    try { hex = secrets.get('accountKey'); } catch (err) { diag(`account: can't unlock the saved key (${err.message}); sign in again`); }
    if (!state || !hex || !/^[0-9a-f]{64}$/i.test(hex)) { encKey = macKey = null; return false; }
    const root = Buffer.from(hex, 'hex');
    encKey = subkey(root, 'enc'); macKey = subkey(root, 'tag');
    return true;
  }
  const linkable = () => Boolean(encKey && state?.lan && state.kdf === KDF);

  const ivOf = buf => buf.subarray(0, 12).toString('hex');
  /**
   * The last gate for a message that opened with our key: not a replay, from a PC with a slot, within its rate. Only an
   * accepted message is remembered or counted, so replaying a captured one costs its real sender nothing, and made-up
   * device ids can't fill the memory (32 PCs x 30 a minute x 20 minutes fits in it).
   */
  function accept(body, id, ip) {
    const now = Date.now(), k = ivOf(body);
    if (seenIv.has(k) || !roomFor(id, ip) || !rateOk(id)) return false;
    if (seenIv.size > 5000) for (const [x, exp] of seenIv) if (exp < now) seenIv.delete(x);
    if (seenIv.size > 25000) return false;
    seenIv.set(k, now + 2 * MAX_SKEW_MS);
    return true;
  }
  const timely = t => typeof t === 'number' && Number.isFinite(t) && Math.abs(Date.now() - t) <= MAX_SKEW_MS;
  // A PC announces itself and answers only on networks where it synced with your other PCs before. A network is
  // recorded only after a two-way sync over TCP (a spoofed packet can't complete one), and only if this PC is on it too, so a
  // MacBook at a cafe or hotel stays quiet. With no such network yet, or no sync for a day, it looks for your other PCs on the
  // network it is on: it announces itself during the first hour of every six it runs, and hears them at any time.
  // shortcut: a hotel that happens to use the same addresses as home counts as home, and a second site with its own PCs
  // links only once there was no sync for a day; tell networks apart by the router's address if that ever matters.
  const plainIp = ip => String(ip).replace(/^::ffff:/i, '');
  const isHome = ip => { const a = plainIp(ip); return /^\d+(\.\d+){3}$/.test(a) && state.homeNets.some(n => inNet(a, n)); };
  const adapters = () => Object.values(os.networkInterfaces()).flat().filter(i => i && (i.family === 'IPv4' || i.family === 4) && !i.internal);
  const homeKnown = () => Boolean(state?.homeNets?.length) && Date.now() - (state.lastSyncAt || 0) < 864e5;
  const looking = () => (Date.now() - startedAt) % (6 * 3600e3) < 3600e3;
  const atHome = () => (homeKnown() ? adapters().some(i => isHome(i.address)) : looking());
  const mayTalkTo = ip => !homeKnown() || isHome(ip);
  const reachable = sock => mayTalkTo(sock.localAddress); // judged by the interface it came in on
  function synced(ip) {
    state.lastSyncAt = Date.now();
    const a = plainIp(ip), mine = adapters().map(i => ({ ip: i.address, net: netOf(i.address, maskBits(i.netmask)) }));
    const n = /^\d+(\.\d+){3}$/.test(a) && mine.find(x => inNet(a, x.net))?.net;
    if (!n || state.homeNets.includes(n)) return;
    const list = [...state.homeNets, n];
    while (list.length > 8) list.splice(Math.max(0, list.findIndex(x => !mine.some(m => inNet(m.ip, x)))), 1); // never drop a network this PC is on
    state.homeNets = list;
  }
  /** At most 30 messages a minute from one PC, so a flood can't fill the replay cache and lock out the real PCs. */
  function rateOk(id) {
    const now = Date.now(), r = rates.get(id);
    if (!r || now - r.from > 60000) { if (rates.size > 256) rates.clear(); rates.set(id, { n: 1, from: now }); return true; }
    return ++r.n <= 30;
  }
  /**
   * A new PC takes one of the 32 slots: at most 3 new ones per 10 minutes from one address, 12 in all. PCs not seen for 30 days
   * are forgotten; when all slots are taken, one that never finished a two-way sync and is offline makes room.
   */
  function roomFor(id, ip) {
    if (state.peers[id]) return true;
    const now = Date.now();
    for (const [pid, p] of Object.entries(state.peers)) if (now - (p.seen || Date.parse(p.joinedAt) || 0) > PEER_EXPIRY_MS) forget(pid);
    newPeers = newPeers.filter(x => now - x.t < 600000);
    if (newPeers.length >= 12 || newPeers.filter(x => x.ip === ip).length >= 3) return false;
    if (Object.keys(state.peers).length >= MAX_PEERS) {
      const spare = Object.entries(state.peers).filter(([, p]) => !p.linked && now - (p.seen || 0) > ONLINE_MS).sort((a, b) => (a[1].seen || 0) - (b[1].seen || 0))[0];
      if (!spare) return false;
      forget(spare[0]);
    }
    newPeers.push({ t: now, ip });
    return true;
  }
  const newPeer = () => ({ joinedAt: new Date().toISOString(), ack: 0, last: 0, slot: crypto.randomUUID(), theirSlot: null });
  function forget(id) {
    delete state.peers[id];
    histories.delete(id);
    try { fs.rmSync(path.join(peerDir, `${id}.jsonl`)); } catch { /* none */ }
  }
  /** Adds samples to a PC's history file and returns the time of the last one saved; over its size, the oldest go. */
  function saveSamples(id, samples) {
    const file = historyOf(id).file;
    let lines = samples.map(s => JSON.stringify(s));
    const bytes = lines.reduce((n, l) => n + l.length + 1, 0);
    let size = 0;
    try { size = fs.statSync(file).size; } catch { /* none yet */ }
    if (size + bytes > MAX_PEER_FILE) {
      const old = size ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
      const keep = [];
      let n = 0;
      for (const l of [...old, ...lines].reverse()) { if ((n += l.length + 1) > MAX_PEER_FILE * 0.75) break; keep.push(l); }
      fs.writeFileSync(file, keep.reverse().join('\n') + '\n');
    } else fs.appendFileSync(file, lines.join('\n') + '\n');
    return samples.at(-1).t;
  }

  // ---- Receiving ----
  function onAnnounce(msg, rinfo) {
    if (msg.length < 21 || msg.length > 2048 || !msg.subarray(0, 5).equals(MAGIC) || !localOk(rinfo.address) || !mayTalkTo(rinfo.address)) return;
    const b = bucket(Date.now()), buckets = [b - 1, b, b + 1];
    const t = msg.subarray(5, 13);
    if (!buckets.some(x => accountTag(macKey, x).equals(t))) return;
    const body = msg.subarray(21);
    const a = open(encKey, body);
    if (!a || !isId(a.dev) || a.dev === me() || state.blocked.includes(a.dev) || !timely(a.t)) return;
    if (!Number.isInteger(a.port) || a.port < 1024 || a.port > 65535) return;
    // The sender's own addresses are sealed inside (since 0.6.6): a captured announce sent on from another address is refused.
    if (Array.isArray(a.ips) && !a.ips.includes(rinfo.address)) return;
    if (!accept(body, a.dev, rinfo.address)) return;
    const p = state.peers[a.dev] ??= newPeer();
    const isNew = !p.seen;
    Object.assign(p, { ip: rinfo.address, port: a.port, seen: Date.now(), name: text(a.name, 64) });
    if (isNew) { diag(`account: found your PC "${p.name || 'Unnamed PC'}" on the home network`); save(); push(a.dev).catch(() => {}); }
  }

  function handleSync(body, ip) {
    const m = open(encKey, body);
    if (!m || !isId(m.from) || m.from === me() || (m.to !== undefined && m.to !== me()) || state.blocked.includes(m.from) || !timely(m.t) || !accept(body, m.from, ip)) return null;
    synced(ip);
    const p = state.peers[m.from] ??= newPeer();
    const rec = cleanRecord(m.record, m.from);
    if (rec) p.record = rec;
    p.seen = Date.now();
    const now = Date.now(), out = [];
    let newest = p.last;
    // A sender that doesn't know this slot counted from an earlier one (this PC signed out, or forgot it): it starts over first.
    const knows = !('slot' in m) || m.slot === p.slot;
    for (const raw of knows && Array.isArray(m.samples) ? m.samples.slice(0, MAX_SAMPLES) : []) {
      const s = cleanSample(raw, now);
      // One dated ahead waits for a later sync, so it can't make this PC skip the ones before it.
      if (s && s.t > newest && s.t <= now) { out.push(s); newest = s.t; }
    }
    if (out.length) p.last = saveSamples(m.from, out); // only what is on disk counts as received, so nothing is lost if this throws
    // Account-wide settings: take them only if they're newer than ours (and not from the future).
    const at = num(m.sharedAt, now + MAX_AHEAD_MS), kAt = num(m.keyAt, now + MAX_AHEAD_MS);
    if (m.shared && typeof m.shared === 'object' && opts.applyShared) {
      const take = {};
      if (at && at > (state.sharedAt || 0)) take.settings = m.shared.settings;
      if (kAt && kAt > (state.keyAt || 0) && 'gemini' in m.shared) take.gemini = m.shared.gemini;
      if (Object.keys(take).length) {
        try {
          // Only what was really applied moves its timestamp, so a value this PC rejects can't freeze later changes.
          const r = opts.applyShared(take), done = r === true ? { settings: Boolean(take.settings), gemini: 'gemini' in take } : r || {};
          if (done.settings) state.sharedAt = at;
          if (done.gemini) state.keyAt = kAt;
          if (done.settings || done.gemini) diag(`account: ${done.gemini ? 'Gemini key' : 'settings'} updated from "${rec?.name || 'another PC'}"`);
        } catch (err) { diag(`account: couldn't apply shared settings: ${err.message}`); }
      }
    }
    save();
    return { ok: true, have: p.last, slot: p.slot, re: ivOf(body) }; // names the request it answers, so an old reply can't stand in for a new one
  }

  // ---- Sending ----
  /** Where to announce: only the home networks this PC is on, each on its own adapter; everywhere while looking for the first PC. */
  function targets() {
    if (opts.announceTo) return opts.announceTo;
    const home = homeKnown() ? adapters().filter(i => isHome(i.address)) : [];
    return (home.length ? home.map(i => broadcastOf(i.address, i.netmask)) : ['255.255.255.255']).map(host => ({ host, port: UDP_PORT }));
  }
  function announce() {
    if (!udp || !port || !atHome()) return;
    const now = Date.now();
    const ips = Object.values(os.networkInterfaces()).flat().filter(i => i && (i.family === 'IPv4' || i.family === 4)).map(i => i.address).slice(0, 24);
    const msg = { dev: me(), name: text(getRecord().name, 64), port, t: now, ips, pad: '' };
    msg.pad = ' '.repeat(Math.max(0, ANNOUNCE_BYTES - Buffer.byteLength(JSON.stringify(msg)))); // measured in bytes: names like "é" or "\"" take more than one
    const body = seal(encKey, msg);
    // Random filler where 0.6.3 and older put an address tag: anyone who knew the public address could spot this PC on any network.
    const pkt = Buffer.concat([MAGIC, accountTag(macKey, bucket(now)), crypto.randomBytes(8), body]);
    for (const to of targets()) udp.send(pkt, to.port, to.host, () => {});
  }

  function post(p, buf) {
    return new Promise((resolve, reject) => {
      const req = http.request({ host: p.ip, port: p.port, method: 'POST', path: '/v1/sync', timeout: 15000, signal: AbortSignal.timeout(60000), // idle and total: a PC that answers byte by byte can't hold it open
        headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': buf.length } }, res => {
        const chunks = []; let size = 0;
        res.on('data', c => { size += c.length; if (size > MAX_BODY) req.destroy(new Error('reply too large')); else chunks.push(c); });
        res.on('end', () => resolve(Buffer.concat(chunks)));
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
      req.end(buf);
    });
  }

  /** Send this PC's record and any history the peer doesn't have yet (at most 30 days on the first sync). */
  async function push(id) {
    if (pushing.has(id)) return;
    pushing.add(id);
    try { if (await pushOnce(id)) await pushOnce(id); } finally { pushing.delete(id); }
  }
  /** Returns true if that PC started over with this one, so its history has to be sent again. */
  async function pushOnce(id) {
    const p = state.peers[id];
    if (!linkable() || !p?.ip || !localOk(p.ip) || !mayTalkTo(p.ip) || !Number.isInteger(p.port) || p.port < 1024 || Date.now() - (p.seen || 0) > ONLINE_MS) return;
    const since = Math.max(p.ack || 0, Date.now() - 30 * 864e5);
    const samples = readOwnHistory(since + 1).slice(-MAX_SAMPLES).map(({ pool, ...s }) => s); // pool reports stay on this PC
    const shared = opts.getShared ? { sharedAt: state.sharedAt || 0, keyAt: state.keyAt || 0, shared: opts.getShared() } : {};
    const msg = seal(encKey, { from: me(), to: id, slot: p.theirSlot ?? null, t: Date.now(), record: getRecord(), samples, ...shared });
    const reply = open(encKey, await post(p, msg));
    if (state?.peers[id] !== p) return false; // signed out, or removed it, meanwhile
    if (!reply?.ok || (reply.re !== undefined && reply.re !== ivOf(msg))) throw new Error('peer did not accept');
    if (reply.re) { p.linked = true; synced(p.ip); } // 0.6.5 and older don't name the request, so their reply proves nothing about this network
    const restart = isId(reply.slot) && reply.slot !== p.theirSlot;
    p.ack = Math.min(Date.now(), Math.max(restart ? 0 : p.ack || 0, num(reply.have, 1e14) ?? 0));
    if (restart) p.theirSlot = reply.slot;
    save();
    return restart;
  }
  const pushAll = () => !server ? Promise.resolve([]) : Promise.allSettled(Object.keys(state?.peers || {}).map(id => push(id).catch(err => diag(`account: sync to ${state.peers[id]?.name || id} failed: ${err.message}`))));

  // ---- Lifecycle ----
  // Linking can be turned off (state.lan false): then this PC opens no ports and sends nothing on the network.
  function start() {
    if (!loadKey() || server || !linkable()) return;
    server = http.createServer((req, res) => {
      if (req.method !== 'POST' || req.url !== '/v1/sync') { req.socket.destroy(); return; }
      if (Number(req.headers['content-length'] || 0) > MAX_BODY) { res.writeHead(413).end(); req.destroy(); return; }
      const chunks = []; let size = 0;
      req.on('data', c => { size += c.length; if (size > MAX_BODY) { res.writeHead(413).end(); req.destroy(); } else chunks.push(c); });
      req.on('end', () => {
        if (res.writableEnded) return;
        let r = null;
        try { r = handleSync(Buffer.concat(chunks), req.socket.remoteAddress); } catch (err) { diag(`account: bad sync message: ${err.message}`); }
        if (!r) { res.writeHead(403).end(); return; } // not our account: say nothing more
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(seal(encKey, r));
      });
    });
    // Checked before any bytes are read: off the home network, or from an address that isn't local, the connection just closes.
    // Short timeouts, at most 4 connections per address, and at most 8 in all from addresses that aren't one of your PCs.
    server.maxConnections = 64;
    const perIp = new Map();
    let strangersOpen = 0;
    server.on('connection', sock => {
      const ip = String(sock.remoteAddress).replace(/^::ffff:/i, ''), n = perIp.get(ip) || 0;
      const known = Object.values(state?.peers || {}).some(p => p.ip && p.ip.replace(/^::ffff:/i, '') === ip);
      if (!localOk(ip) || !reachable(sock) || n >= 4 || (!known && strangersOpen >= 8)) { sock.destroy(); return; }
      perIp.set(ip, n + 1);
      if (!known) strangersOpen++;
      sock.once('close', () => { const m = (perIp.get(ip) || 1) - 1; if (m) perIp.set(ip, m); else perIp.delete(ip); if (!known) strangersOpen--; });
      sock.setTimeout(10000, () => sock.destroy());
    });
    server.headersTimeout = 10000; server.requestTimeout = 20000; server.keepAliveTimeout = 2000;
    server.on('error', err => diag(`account: sync server error: ${err.message}`));
    server.on('clientError', (_err, sock) => sock.destroy()); // no "400 Bad Request" for strangers to fingerprint
    server.listen(0, opts.bindHost ?? '0.0.0.0', () => { port = server.address().port; announce(); });
    udp = dgram.createSocket({ type: 'udp4' });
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
    const weak = passwordProblem(password, address);
    if (weak) throw new Error(weak);
    const k = deriveKey(address, password);
    stop();
    if (state?.address !== address) {
      state = { address, joinedAt: new Date().toISOString(), sharedAt: 0, keyAt: 0, kdf: KDF, lan: true, blocked: [], homeNets: [], lastSyncAt: 0, peers: Object.create(null) }; // a different account: forget its PCs
      fs.rmSync(peerDir, { recursive: true, force: true }); histories.clear();
    } else {
      state.kdf = KDF; // same address: keep the PCs you already had; they reconnect once they use the same password
    }
    secrets.set('accountKey', k.toString('hex'));
    startedAt = Date.now(); // just signed in: look for your other PCs now
    save();
    if (!loadKey()) throw new Error("Couldn't save the account key with Windows encryption.");
    start();
    return status();
  }
  function leave() {
    stop();
    try { secrets.clear('accountKey'); } catch { /* store damaged: removing account.json below is enough */ }
    fs.rmSync(peerDir, { recursive: true, force: true }); histories.clear();
    try { fs.rmSync(file); } catch { /* already gone */ }
    state = null; encKey = macKey = null;
  }
  /** Removes a PC from this account on this PC: its data is deleted and its messages are ignored from now on. */
  function block(id) {
    if (!state || !isId(id)) return;
    if (!state.blocked.includes(id)) state.blocked.push(id);
    forget(id);
    save();
  }
  function unblock(id) { if (state && isId(id)) { state.blocked = state.blocked.filter(x => x !== id); save(); } }
  /** A shared setting or the Gemini key changed on this PC: it becomes the newest, and goes to the other PCs now. */
  function touchShared(what = 'settings') {
    if (!state) return;
    const k = what === 'key' ? 'keyAt' : 'sharedAt';
    state[k] = Math.max(Date.now(), (state[k] || 0) + 1); save(); // beats a peer's clock that runs ahead (up to the 10 min allowed)
    pushAll();
  }
  /** A key from before keys were shared (0.6.1): offered with the oldest possible date, so any key saved since then wins. */
  function offerKey() { if (state && !state.keyAt) { state.keyAt = 1; save(); pushAll(); } }
  /** Back from sleep: look for the other PCs now, not hours later. */
  function wake() { startedAt = Date.now(); announce(); }
  function setLan(on) {
    if (!state) return;
    state.lan = Boolean(on); save();
    if (state.lan) start(); else stop();
  }

  function status() {
    if (!state) return { joined: false };
    if (!encKey) loadKey();
    const now = Date.now();
    return {
      joined: Boolean(encKey), address: state.address, joinedAt: state.joinedAt, lan: state.lan, needsRejoin: state.kdf !== KDF,
      listening: Boolean(port), blocked: state.blocked,
      peers: Object.entries(state.peers).map(([id, p]) => ({ id, name: p.record?.name || p.name || 'Unnamed PC', online: now - (p.seen || 0) < ONLINE_MS,
        seen: p.seen || null, joinedAt: p.joinedAt, record: p.record || null })),
    };
  }
  const peerHistory = (id, sinceMs) => (isId(id) ? historyOf(id).read(sinceMs).slice(-20000) : []); // ~70 days at one sample per 5 min

  return { join, leave, start, stop, status, block, unblock, setLan, pushAll, touchShared, offerKey, wake, get sharedAt() { return state?.sharedAt ?? 0; }, get keyAt() { return state?.keyAt ?? 0; }, announce, peerHistory, get port() { return port; } };
}

module.exports = { createAccount, deriveKey, passwordProblem, isLocalIp, cleanRecord, cleanSample, seal, open, accountTag, broadcastOf, netOf, inNet, UDP_PORT };
