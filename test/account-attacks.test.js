// PC linking under attack: replayed packets (no password needed) and a hostile PC that knows the password.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const dgram = require('node:dgram');
const crypto = require('node:crypto');
const { createAccount, deriveKey, seal, open, accountTag, broadcastOf, netOf, inNet, cleanSample } = require('../src/main/account');

const ADDR = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', PW = 'Green-Tractor-49-Lamp', ME = '11111111-1111-4111-8111-111111111111';
const root = deriveKey(ADDR, PW);
const sub = label => Buffer.from(crypto.hkdfSync('sha256', root, Buffer.alloc(0), `beam-miner-${label}`, 32));
const enc = sub('enc');
const id = n => `${String(n).padStart(8, '0')}-2222-4222-8222-222222222222`;
const wait = ms => new Promise(r => setTimeout(r, ms));

async function setup(over = {}, state = null) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beam-atk-'));
  const mem = { accountKey: root.toString('hex') };
  if (state) fs.writeFileSync(path.join(dataDir, 'account.json'), JSON.stringify({ address: ADDR, kdf: 2, lan: true, ...state }));
  else fs.writeFileSync(path.join(dataDir, 'account.json'), JSON.stringify({ address: ADDR, kdf: 2, lan: true }));
  const udpPort = 20000 + crypto.randomInt(20000);
  const a = createAccount({ dataDir, secrets: { get: k => mem[k] ?? null, set: (k, v) => { mem[k] = v; }, clear() {} }, getRecord: () => ({ id: ME, name: 'Me' }), readOwnHistory: () => [], bindHost: '127.0.0.1', udpPort, announceTo: [], ...over });
  a.start();
  await wait(100);
  const post = buf => new Promise(res => {
    const req = http.request({ host: '127.0.0.1', port: a.port, method: 'POST', path: '/v1/sync' }, r => { const c = []; r.on('data', d => c.push(d)); r.on('end', () => res({ code: r.statusCode, body: open(enc, Buffer.concat(c)) })); });
    req.on('error', () => res({ code: 0 })); req.end(buf);
  });
  return { a, dataDir, udpPort, post, send: async o => (await post(seal(enc, o))).code };
}
/** A PC with the password: announces itself and answers pushes with reply(request). */
async function fakePeer(udpPort, n, reply) {
  const got = [];
  const server = http.createServer((req, res) => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => { const buf = Buffer.concat(c); got.push(open(enc, buf)); res.end(seal(enc, reply(buf))); }); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const udp = dgram.createSocket('udp4');
  const packet = (extra = {}) => Buffer.concat([Buffer.from('BEAM2'), accountTag(macKey, Math.floor(Date.now() / 600000)), Buffer.alloc(8), seal(enc, { dev: id(n), name: 'Peer', port: server.address().port, t: Date.now(), ...extra })]);
  return { got, packet, send: async p => { udp.send(p, udpPort, '127.0.0.1'); await wait(150); }, close: () => { udp.close(); server.close(); } };
}
const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'account.js'), 'utf8');
const macKey = sub(src.match(/macKey = subkey\(root, '([^']+)'\)/)[1]);

test('replaying a captured announce does not lock the real PC out', async () => {
  const { a, udpPort, send } = await setup();
  const p = await fakePeer(udpPort, 1, b => ({ ok: true, have: 0, re: b.subarray(0, 12).toString('hex') }));
  const packet = p.packet();
  await p.send(packet);
  assert.equal(a.status().peers.length, 1);
  for (let i = 0; i < 80; i++) p.send(packet);
  await wait(300);
  assert.equal(await send({ from: id(1), t: Date.now() }), 200, 'the real PC still syncs');
  p.close(); a.stop();
});

test('an announce sent on from another address is refused', async () => {
  const { a, udpPort } = await setup();
  const p = await fakePeer(udpPort, 1, () => ({ ok: true }));
  await p.send(p.packet({ ips: ['192.168.1.77'] }));
  assert.equal(a.status().peers.length, 0);
  await p.send(p.packet({ ips: ['192.168.1.77', '127.0.0.1'] }));
  assert.equal(a.status().peers.length, 1);
  p.close(); a.stop();
});

test('made-up device ids can not use up the replay memory or the slots', async () => {
  const { a, send } = await setup();
  assert.equal(await send({ from: id(1), t: Date.now() }), 200);
  const codes = {};
  for (let i = 100; i < 700; i++) { const c = await send({ from: id(i), t: Date.now() }); codes[c] = (codes[c] || 0) + 1; }
  assert.deepEqual(codes, { 200: 2, 403: 598 }, 'three new PCs from one address, no more');
  assert.equal(await send({ from: id(1), t: Date.now() }), 200);
  a.stop();
});

test('nothing is pushed off the home network, and a new PC there is ignored', async () => {
  const away = await setup({}, { homeNets: ['10.9.9'], lastSyncAt: Date.now() });
  const p = await fakePeer(away.udpPort, 1, b => ({ ok: true, re: b.subarray(0, 12).toString('hex') }));
  await p.send(p.packet());
  assert.equal(away.a.status().peers.length, 0);
  assert.equal(p.got.length, 0, 'no record, history or key sent');
  p.close(); away.a.stop();
  const home = await setup({ getShared: () => ({ settings: {}, gemini: null }) }, { homeNets: ['127.0.0'], lastSyncAt: Date.now() });
  const q = await fakePeer(home.udpPort, 1, b => ({ ok: true, re: b.subarray(0, 12).toString('hex') }));
  await q.send(q.packet());
  assert.equal(q.got.length, 1);
  q.close(); home.a.stop();
});

test('a reply must answer this very request', async () => {
  for (const [reply, ok] of [[b => ({ ok: true, have: 5, re: b.subarray(0, 12).toString('hex') }), true], [() => ({ ok: true, have: 5, re: 'ab'.repeat(12) }), false]]) {
    const { a, udpPort, dataDir } = await setup();
    const p = await fakePeer(udpPort, 1, reply);
    await p.send(p.packet());
    const st = JSON.parse(fs.readFileSync(path.join(dataDir, 'account.json'), 'utf8'));
    assert.equal(st.peers[id(1)].linked === true, ok);
    assert.equal(st.peers[id(1)].ack, ok ? 5 : 0);
    p.close(); a.stop();
  }
});

test('one PC filling its history never costs another PC its samples, and only saved ones are confirmed', async () => {
  const { a, dataDir, post } = await setup();
  const now = Date.now(), big = (from, n) => Array.from({ length: 9000 }, (_, i) => ({ t: now - 25 * 864e5 + (n * 9000 + i) * 10000, cpu: { algo: 'a'.repeat(24), hs: 123456789012, sats: 12345678, tempC: 100, w: 1000 }, gpu: { algo: 'b'.repeat(24), hs: 123456789012 }, life: 1e11, pend: 1e11 }));
  for (let n = 0; n < 5; n++) {
    const r = await post(seal(enc, { from: id(1), t: Date.now(), samples: big(id(1), n).slice(0, 8000) }));
    assert.equal(r.code, 200);
    const saved = fs.readFileSync(path.join(dataDir, 'peers', `${id(1)}.jsonl`), 'utf8').trim().split('\n');
    assert.equal(r.body.have, JSON.parse(saved.at(-1)).t, 'confirmed up to the last sample on disk');
  }
  assert.ok(fs.statSync(path.join(dataDir, 'peers', `${id(1)}.jsonl`)).size <= 2 * 1024 * 1024);
  const r = await post(seal(enc, { from: id(2), t: Date.now(), samples: [{ t: now - 1000, cpu: { algo: 'rx', hs: 1, sats: 1 } }] }));
  assert.equal(r.body.have, now - 1000);
  assert.equal(a.peerHistory(id(2), 0).length, 1);
  a.stop();
});

test('a change that changes nothing, or is dated ahead, can not hold back a real one', async () => {
  let real = false;
  const { a, send } = await setup({ applyShared: () => ({ settings: real, gemini: false }) });
  const at = Date.now();
  await send({ from: id(1), t: Date.now(), sharedAt: at + 30000, keyAt: 0, shared: { settings: { 'x.y': 1 } } });
  assert.equal(a.sharedAt, 0);
  real = true;
  await send({ from: id(1), t: Date.now(), sharedAt: at + 9 * 60000, keyAt: 0, shared: { settings: {} } });
  assert.equal(a.sharedAt, 0, 'more than a minute ahead');
  await send({ from: id(1), t: Date.now(), sharedAt: at, keyAt: 0, shared: { settings: {} } });
  assert.equal(a.sharedAt, at);
  a.stop();
});

test('announces have one size whatever the PC is called, and go to the right broadcast address', async () => {
  const sizes = new Set();
  for (const name of ['A', 'é'.repeat(64), '"\\'.repeat(32), '名'.repeat(64)]) {
    const listener = dgram.createSocket('udp4');
    await new Promise(r => listener.bind(0, '127.0.0.1', r));
    const got = new Promise(r => listener.once('message', m => r(m.length)));
    const { a } = await setup({ getRecord: () => ({ id: ME, name }), announceTo: [{ host: '127.0.0.1', port: listener.address().port }] });
    sizes.add(await got);
    a.stop(); listener.close();
  }
  assert.equal(sizes.size, 1);
  assert.ok([...sizes][0] < 1400, 'fits one packet');
  assert.equal(broadcastOf('192.168.1.20', '255.255.255.0'), '192.168.1.255');
  assert.equal(broadcastOf('10.1.2.3', '255.255.0.0'), '10.1.255.255');
});

test('home networks follow the real subnet, never wider than /16', () => {
  const home = netOf('192.168.4.10', 22);
  assert.equal(home, '192.168.4.0/22');
  assert.ok(inNet('192.168.5.11', home)); assert.ok(!inNet('192.168.8.1', home));
  assert.equal(netOf('10.1.2.3', 8), '10.1.0.0/16');
  assert.ok(inNet('192.168.1.7', '192.168.1.0/24')); assert.ok(!inNet('192.168.0.7', '192.168.1.0/24'));
});

test('after a day without a sync a PC on a new network is heard again', async () => {
  const { a, udpPort } = await setup({}, { homeNets: ['192.168.1'], lastSyncAt: Date.now() - 25 * 3600e3 });
  const p = await fakePeer(udpPort, 1, b => ({ ok: true, have: 0, re: b.subarray(0, 12).toString('hex') }));
  await p.send(p.packet());
  assert.equal(a.status().peers.length, 1);
  assert.ok(p.got.length > 0, 'and gets this PC\'s status');
  p.close(); a.stop();
});

test('a message meant for another PC is refused; samples dated ahead wait; tiny speeds are dropped', async () => {
  const { a, post, send } = await setup();
  assert.equal(await send({ from: id(1), to: id(2), t: Date.now() }), 403);
  const s = t => ({ t, cpu: { algo: 'yescrypt', hs: 100, sats: 1 } });
  const now = Date.now(), r = await post(seal(enc, { from: id(1), to: ME, t: now, samples: [s(now - 1000), s(now + 300000)] }));
  assert.equal(r.body.have, now - 1000);
  assert.equal(cleanSample({ t: now, cpu: { algo: 'yescrypt', hs: 1e-300, sats: 1 } }, now).cpu.hs, null);
  a.stop();
});

test('history is sent again to a PC that signed out and back in, once', async () => {
  const now = Date.now(), own = [1, 2, 3].map(i => ({ t: now - i * 300000 })).reverse();
  const { a, udpPort } = await setup({ readOwnHistory: since => own.filter(s => s.t >= since) });
  let slot = id(8), have = 0;
  const p = await fakePeer(udpPort, 1, b => {
    const m = open(enc, b);
    if (m.slot === slot && m.samples.length) have = m.samples.at(-1).t;
    return { ok: true, have, slot, re: b.subarray(0, 12).toString('hex') };
  });
  await p.send(p.packet()); await a.pushAll();
  assert.equal(have, now - 300000);
  p.got.length = 0; await a.pushAll();
  assert.deepEqual(p.got.map(m => m.samples.length), [0], 'nothing new, nothing sent');
  slot = id(9); have = 0; p.got.length = 0; // that PC forgot everything
  await a.pushAll();
  assert.deepEqual(p.got.map(m => m.samples.length), [0, 3]);
  p.close(); a.stop();
});

test('a PC that never finishes answering gets one sync at a time', async () => {
  const { a, udpPort } = await setup();
  let hits = 0;
  const slow = http.createServer((q, r) => { hits++; q.resume(); r.writeHead(200); r.write('x'); });
  await new Promise(r => slow.listen(0, '127.0.0.1', r));
  const p = await fakePeer(udpPort, 1, () => ({}));
  await p.send(p.packet({ port: slow.address().port }));
  for (let i = 0; i < 20; i++) a.pushAll();
  await wait(200);
  assert.equal(hits, 1);
  slow.closeAllConnections(); slow.close(); p.close(); a.stop();
});

test('an old Gemini key is only offered: any key saved since wins', async () => {
  const applied = [], { a, send } = await setup({ getShared: () => ({ settings: {}, gemini: 'x' }), applyShared: s => { applied.push(s); return { settings: true, gemini: true }; } });
  a.offerKey();
  assert.equal(a.keyAt, 1);
  await send({ from: id(1), t: Date.now(), sharedAt: 0, keyAt: 1000, shared: { gemini: 'newer' } });
  assert.equal(applied.at(-1)?.gemini, 'newer');
  a.offerKey();
  assert.equal(a.keyAt, 1000, 'never downgraded');
  a.stop();
});
