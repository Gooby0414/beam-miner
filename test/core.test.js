// SPDX-License-Identifier: GPL-3.0-or-later
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseNvidiaSmi, classifyVendor, mergeGpus, aesSupport } = require('../src/main/hardware');
const caps = require('../src/main/capabilities');
const config = require('../src/main/config');
const { createStore } = require('../src/main/secrets');

const GB = 1024 ** 3;
const rig = (over = {}) => ({
  os: { arch: 'x64' },
  cpu: { brand: 'Test CPU', threads: 32, cacheL3Bytes: 36 * 1024 * 1024, aes: true },
  memory: { total: 32 * GB },
  gpus: [{ index: 0, vendor: 'nvidia', name: 'RTX Test', vramMB: 16376 }],
  ...over,
});

test('nvidia-smi CSV parsing, N/A becomes null', () => {
  const [g] = parseNvidiaSmi('0, NVIDIA GeForce RTX 4070 Ti SUPER, GPU-1, 16376, 2548, 6, 34, [N/A], 285.00, 31, 2535, 617.24\r\n');
  assert.equal(g.name, 'NVIDIA GeForce RTX 4070 Ti SUPER');
  assert.equal(g.vramTotalMB, 16376);
  assert.equal(g.powerW, null);
  assert.equal(g.driver, '617.24');
  assert.deepEqual(parseNvidiaSmi(''), []);
});

test('vendor classification and GPU merge', () => {
  assert.equal(classifyVendor('Advanced Micro Devices, Inc. AMD Radeon RX 7800 XT'), 'amd');
  assert.equal(classifyVendor('NVIDIA GeForce GTX 1660'), 'nvidia');
  assert.equal(classifyVendor('Intel(R) UHD Graphics 770'), 'intel');
  const gpus = mergeGpus(
    [{ vendor: 'NVIDIA', model: 'NVIDIA GeForce RTX 4070', vram: 4095 }, { vendor: 'Microsoft', model: 'Microsoft Basic Display Adapter', vram: 0 },
      { vendor: 'AMD', model: 'AMD Radeon RX 6600', vram: 8192 }],
    [{ name: 'NVIDIA GeForce RTX 4070', vramTotalMB: 12282, driver: '1', uuid: 'u' }]);
  assert.deepEqual(gpus.map(g => [g.index, g.vendor, g.vramMB]), [[0, 'nvidia', 12282], [1, 'amd', 8192]]);
});

test('AES: missing flag on Windows is unknown, elsewhere absent', () => {
  assert.equal(aesSupport('fpu sse aes avx2', 'linux'), true);
  assert.equal(aesSupport('fpu sse', 'windows'), null);
  assert.equal(aesSupport('fpu sse', 'linux'), false);
});

test('capabilities: strong rig supports RandomX and GPU algos', () => {
  const rows = caps.assessCapabilities(rig());
  assert.equal(rows.find(r => r.algorithm === 'randomx').status, 'supported');
  assert.equal(rows.find(r => r.algorithm === 'kawpow').status, 'supported');
});

test('capabilities: weak / unusual hardware degrades gracefully', () => {
  const rows = caps.assessCapabilities(rig({
    memory: { total: 2 * GB }, cpu: { brand: 'Old', threads: 2, aes: false },
    gpus: [{ index: 0, vendor: 'nvidia', name: 'GT 710', vramMB: 2048 }, { index: 1, vendor: 'intel', name: 'Arc', vramMB: 8192 }],
  }));
  const rx = rows.find(r => r.algorithm === 'randomx');
  assert.equal(rx.status, 'limited');
  assert.equal(rx.reasons.length, 2);
  assert.ok(rows.filter(r => r.device !== 'CPU').every(r => r.status === 'unsupported'));
  assert.equal(caps.assessCapabilities(rig({ os: { arch: 'ia32' } })).find(r => r.algorithm === 'randomx').status, 'unsupported');
  assert.ok(caps.recommendations(rig({ gpus: [] }), []).some(t => t.includes('No dedicated GPU')));
});

test('default limits: half the threads, capped by L3 (2 MB per RandomX thread)', () => {
  assert.equal(caps.defaultLimits(rig()).cpuThreads, 16);
  assert.equal(caps.defaultLimits(rig({ cpu: { threads: 32, cacheL3Bytes: 8 * 1024 * 1024 } })).cpuThreads, 4);
  assert.equal(caps.defaultLimits(rig({ cpu: { threads: 1 } })).cpuThreads, 1);
});

test('config: sanitize drops bad values and unknown keys', () => {
  const { config: c, rejected } = config.sanitize({ limits: { cpuMaxTempC: 100, gpuMaxTempC: 70 }, evil: { wallet: 'x' }, startup: { launchOnLogin: 'yes' } });
  assert.equal(c.limits.cpuMaxTempC, 85, 'a temperature cutoff above 95 °C is refused');
  assert.equal(c.limits.gpuMaxTempC, 70);
  assert.equal(c.startup.launchOnLogin, false);
  assert.equal(c.evil, undefined);
  assert.deepEqual(rejected.sort(), ['limits.cpuMaxTempC', 'startup.launchOnLogin']);
});

test('config: applyPatch validates, load/save round-trips, corrupt file falls back', () => {
  const base = config.defaults();
  assert.throws(() => config.applyPatch(base, { 'limits.cpuMaxTempC': 120 }), /Invalid/);
  assert.throws(() => config.applyPatch(base, { 'mining.devFee': 1 }), /Unknown/);
  const next = config.applyPatch(base, { 'limits.cpuThreads': null, 'limits.cpuMaxTempC': 75 });
  assert.equal(base.limits.cpuMaxTempC, 85, 'original untouched');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beam-'));
  const file = path.join(dir, 'settings.json');
  config.save(file, next);
  assert.deepEqual(config.load(file), next);
  fs.writeFileSync(file, '{not json');
  assert.deepEqual(config.load(file), config.defaults());
  assert.ok(fs.readdirSync(dir).some(f => f.includes('.corrupt-')));
});

test('secrets: encrypted at rest, validated, clearable', () => {
  const fake = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from([...s].reverse().join('')), decryptString: b => [...b.toString()].reverse().join('') };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'beam-')), 'secrets.json');
  const store = createStore(file, fake);
  const key = 'AIzaSyTESTKEY_1234567890abcdef';
  assert.throws(() => store.set('gemini', 'my seed phrase words here'), /API key/);
  store.set('gemini', key);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(key), 'plaintext never written');
  assert.equal(store.get('gemini'), key);
  store.clear('gemini');
  assert.equal(store.has('gemini'), false);
  assert.throws(() => createStore(file, { ...fake, isEncryptionAvailable: () => false }).set('gemini', key), /unavailable/);
});

const crypto = require('node:crypto');
const updater = require('../src/main/updater');
const net = require('../src/main/net');

test('secrets: accepts newer Google key formats with dots', () => {
  const fake = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
  const store = createStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'beam-')), 's.json'), fake);
  store.set('gemini', 'AQ.Ab8RN6Kx-example_key.with.dots-0123456789');
  assert.equal(store.has('gemini'), true);
  assert.throws(() => store.set('gemini', 'short'), /20 to 512/);
});

test('updater: version compare', () => {
  assert.ok(updater.isNewer('0.2.0', '0.1.9'));
  assert.ok(updater.isNewer('v1.10.0', '1.9.3'));
  assert.ok(!updater.isNewer('0.1.0', '0.1.0'));
  assert.ok(!updater.isNewer('0.1.0', '0.2.0'));
});

test('updater: signed checksum list verifies; tampering is refused', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pub = publicKey.export({ type: 'spki', format: 'pem' });
  const sums = `${'a'.repeat(64)}  BEAM-Miner-0.2.0-setup.exe\n${'b'.repeat(64)}  BEAM-Miner-0.2.0-portable.exe\n`;
  const sig = crypto.sign(null, Buffer.from(sums), privateKey).toString('base64');
  assert.ok(updater.verifySignature(sums, sig, pub));
  assert.ok(!updater.verifySignature(sums.replace('a', 'c'), sig, pub), 'edited list rejected');
  assert.ok(!updater.verifySignature(sums, sig), 'other key (the real BEAM key) rejects it');
  assert.ok(!updater.verifySignature(sums, 'not base64 at all!!', pub));
  assert.equal(updater.parseSums(sums).get('BEAM-Miner-0.2.0-setup.exe'), 'a'.repeat(64));
  assert.equal(updater.assetName('portable', '0.2.0'), 'BEAM-Miner-0.2.0-portable.exe');
});

test('net: only allowlisted HTTPS hosts', async () => {
  assert.ok(net.isAllowed('https://api.github.com/repos/x/y/releases/latest'));
  assert.ok(!net.isAllowed('http://api.github.com/'));
  assert.ok(!net.isAllowed('https://evil.example/'));
  assert.ok(!net.isAllowed('https://api.github.com.evil.example/'));
  await assert.rejects(net.request('https://evil.example/x', { purpose: 'test' }), /allowlist/);
  assert.equal(net.log.at(-1).action, 'blocked');
});

test('config: device id is read-only from the UI, names validated', () => {
  const base = config.defaults();
  assert.throws(() => config.applyPatch(base, { 'device.id': crypto.randomUUID() }), /Unknown/);
  assert.equal(config.applyPatch(base, { 'device.name': 'Gaming PC' }).device.name, 'Gaming PC');
  assert.throws(() => config.applyPatch(base, { 'device.name': 'x'.repeat(65) }), /Invalid/);
  assert.throws(() => config.applyPatch(base, { 'device.name': '   ' }), /Invalid/);
  const id = crypto.randomUUID();
  assert.equal(config.sanitize({ device: { id } }).config.device.id, id, 'id survives load from disk');
  assert.equal(config.sanitize({ device: { id: 'nope' } }).config.device.id, null);
});

test('no mojibake (UTF-8 read as ANSI) in source or docs', () => {
  // Built from char codes so this file never contains the pattern itself: A-circumflex + Latin-1 symbol, or a-circumflex + euro sign.
  const MOJIBAKE = new RegExp(`${String.fromCharCode(0xc2)}[${String.fromCharCode(0xa0)}-${String.fromCharCode(0xbf)}]|${String.fromCharCode(0xe2, 0x20ac)}`);
  const root = path.join(__dirname, '..');
  const bad = [];
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', 'dist', '.git', 'fonts'].includes(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(js|html|css|md|json|yml)$/.test(e.name) && MOJIBAKE.test(fs.readFileSync(p, 'utf8'))) bad.push(path.relative(root, p));
    }
  };
  walk(root);
  assert.deepEqual(bad, []);
});

test('updater: picks the newest build of the right kind from a checksum list', () => {
  const h = 'a'.repeat(64);
  const sums = ['0.2.9-setup', '0.2.10-setup', '0.3.0-portable', '0.2.1-setup'].map(v => `${h}  BEAM-Miner-${v}.exe`).join('\n') + `\n${h}  sbom.cdx.json\n`;
  assert.equal(updater.latestInSums(sums, 'setup'), '0.2.10');
  assert.equal(updater.latestInSums(sums, 'portable'), '0.3.0');
  assert.equal(updater.latestInSums(`${h}  other.exe\n`, 'setup'), null);
});

test('config: local update folder cannot be set from the UI', () => {
  assert.throws(() => config.applyPatch(config.defaults(), { 'updates.localFolder': 'C:\\evil' }), /Unknown/);
  assert.equal(config.sanitize({ updates: { localFolder: 'C:\\builds\\dist' } }).config.updates.localFolder, 'C:\\builds\\dist');
});

test('miner: payout address picks the pool; config is plain and local-only', () => {
  const { coinFor, buildConfig } = require('../src/main/miner');
  const xmr = '4' + 'A'.repeat(94);
  assert.equal(coinFor(xmr), 'XMR');
  assert.equal(coinFor('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'), 'BTC');
  assert.equal(coinFor('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa'), 'BTC');
  assert.equal(coinFor('abandon ability able about above absent'), null); // seed-phrase-like text is refused
  const c = buildConfig({ address: '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', worker: 'pc', threads: 4, port: 45000, token: 't' });
  assert.equal(c.pools[0].user, 'BTC:1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa.pc'); // unMineable RandomX for BTC on CPU
  assert.equal(c.pools[0].algo, 'rx/0');
  assert.equal(c.http.host, '127.0.0.1');
  assert.equal(c.cpu.rx.length, 4);
  assert.deepEqual(c.pools.map(p => [p.url, p.tls]), [['rx.unmineable.com:4444', true], ['rx.unmineable.com:3333', false]]); // encrypted first, plain fallback
  assert.equal(c.pools[1].user, c.pools[0].user);
  assert.deepEqual(buildConfig({ address: xmr, worker: 'pc', threads: 1, port: 1, token: 't' }).pools.map(p => p.url), ['gulf.moneroocean.stream:20128', 'gulf.moneroocean.stream:10128']);
});

test('miner: GPU config mines KawPow through the CUDA plugin, CPU off; BTC GPU goes to zpool', () => {
  const { buildConfig, createMiner } = require('../src/main/miner');
  const xmr = '4' + 'A'.repeat(94);
  const c = buildConfig({ device: 'gpu', address: xmr, worker: 'pc', cudaLoader: 'C:\\e\\xmrig-cuda.dll', port: 1, token: 't' });
  assert.equal(c.cpu.enabled, false);
  assert.deepEqual(c.cuda, { enabled: true, loader: 'C:\\e\\xmrig-cuda.dll' });
  assert.equal(c.pools[0].algo, 'kawpow');
  assert.equal(buildConfig({ device: 'gpu', address: '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', worker: 'pc', cudaLoader: 'x', port: 1, token: 't' }).pools[0].url, 'kawpow.na.mine.zpool.ca:1325');
});

test('earnings ledger: lifetime = waiting + paid, so a payout moving pending to paid keeps it', async () => {
  const net = require('../src/main/net');
  const { createEarnings } = require('../src/main/earnings');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beam-earn-'));
  const real = net.request;
  let pending = 0.0005, paid = 0;
  net.request = async url => ({ ok: true, json: async () => url.includes('coingecko') ? { bitcoin: { usd: 50000 } }
    : url.includes('zpool') ? { unpaid: 0, unsold: 0, paidtotal: 0 }
    : url.includes('/stats') ? { data: { paid: String(paid), rewarded: { past_24h: '0' } } }
    : { data: { uuid: 'u', balance: String(pending), payment_threshold: '0.00075' } } });
  try {
    const e = createEarnings(dir, () => 'BTC');
    assert.equal((await e.refresh('addr')).lifetime, 0.0005);
    pending = 0.0001; paid = 0.0008; // pool paid out
    const r = await e.refresh('addr');
    assert.equal(r.paid, 0.0008); assert.equal(r.pending, 0.0001); assert.ok(Math.abs(r.lifetime - 0.0009) < 1e-12);
    assert.equal(e.cached('addr').usd, 50000);
  } finally { net.request = real; }
});

test('optimizer: ranks by real 24h pay x this card hashrate, skips dead algos, and does not flap', () => {
  const { rank, choose } = require('../src/main/optimizer');
  const status = {
    kawpow:     { port: 1325, mbtc_mh_factor: 1000, actual_last24h: 0.1, estimate_current: 0.12, fees: 1, workers: 139 },
    evrprogpow: { port: 1330, mbtc_mh_factor: 1000, actual_last24h: 0.3, estimate_current: 0.28, fees: 1, workers: 43 },
    meowpow:    { port: 1327, mbtc_mh_factor: 1000, actual_last24h: 0.9, estimate_current: 0.2, fees: 1, workers: 2 },
  };
  const rows = rank(status, { kawpow: 37.5e6, evrprogpow: 30e6, meowpow: 36e6 });
  // kawpow: 0.0375 GH x 0.1 mBTC = 3.75e-6 BTC/day before fees
  assert.ok(Math.abs(rows.find(r => r.algo === 'kawpow').btcPerDay - 3.75e-6 * 0.99 * 0.99) < 1e-12);
  assert.equal(choose(rows, null).algo, 'evrprogpow'); // meowpow pays most but has too few workers to trust
  assert.equal(choose(rank(status, { kawpow: 37.5e6, evrprogpow: 13e6 }), 'kawpow').algo, 'kawpow'); // 4% better is not worth a restart
  assert.equal(choose(rank(status, { kawpow: 37.5e6 }), 'evrprogpow').algo, 'kawpow'); // current one no longer measured: take what we have
});

test('auto-switch: leaves an algorithm that barely runs, however good its old speed was', () => {
  const { barelyRan, withoutFailing } = require('../src/main/optimizer');
  // 2026-12-22: evrprogpow showed a speed in 9 of 64 checks, and Auto stayed on it for five hours.
  assert.equal(barelyRan(2, 15), true);
  assert.equal(barelyRan(0, 5), true);
  assert.equal(barelyRan(3, 5), false);  // a 5-minute measurement: the first minutes only load the data
  assert.equal(barelyRan(12, 15), false);
  assert.equal(barelyRan(0, 2), false);  // too early to tell
  const algos = { kawpow: 1, evrprogpow: 2 };
  assert.deepEqual(withoutFailing(algos, { evrprogpow: 100 }, 50), { kawpow: 1 });
  assert.deepEqual(withoutFailing(algos, { evrprogpow: 100 }, 101), algos); // tried again later
  assert.deepEqual(withoutFailing(algos, { evrprogpow: 100, kawpow: 100 }, 50), algos); // never left with nothing
});

test('SRBMiner args: zpool route for the chosen algo, BTC payout, GPU-only, no MSR tweaks, local API', () => {
  const { buildSrbArgs, poolInfo } = require('../src/main/miner');
  const a = buildSrbArgs({ address: '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', worker: 'pc', algo: 'evrprogpow', port: 1330, logFile: 'x.log' });
  const arg = k => a[a.indexOf(k) + 1];
  assert.equal(arg('--pool'), 'evrprogpow.na.mine.zpool.ca:1330');
  assert.equal(arg('--wallet'), '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa');
  assert.match(arg('--password'), /^c=BTC,ID=pc-gpu$/);
  for (const f of ['--disable-cpu', '--disable-msr-tweaks', '--disable-worker-watchdog']) assert.ok(a.includes(f), f);
  assert.ok(!a.includes('--api-enable'), 'SRBMiner API listens on all interfaces; must stay off');
  assert.equal(poolInfo('BTC', 'gpu', 'evrprogpow', 1330).url, 'evrprogpow.na.mine.zpool.ca:1330');
  assert.equal(poolInfo('XMR', 'gpu', 'evrprogpow', 1330).url, require('../src/main/miner').POOLS.XMR.gpu.url); // XMR never rerouted
});

test('CPU auto-switch: RandomX priced from the Monero network, SRBMiner CPU args', () => {
  const { randomxEntry, rank, CPU_ALGOS } = require('../src/main/optimizer');
  const { buildSrbArgs } = require('../src/main/miner');
  // 733.4e9 difficulty, 0.6225 XMR reward, XMR $358.27, BTC $44975 -> ~0.584 mBTC per MH/s per day
  const e = randomxEntry({ difficulty: 733400598104, value: 622536440000 }, { monero: { usd: 358.27 }, bitcoin: { usd: 44975 } });
  assert.ok(Math.abs(e.actual_last24h - 0.5842) < 0.001, String(e.actual_last24h));
  const rows = rank({ randomx: e, yescrypt: { port: 6233, mbtc_mh_factor: 1, actual_last24h: 0.2757, fees: 0.5, workers: 1861 } }, { randomx: 6000, yescrypt: 3000 }, CPU_ALGOS);
  assert.equal(rows[0].algo, 'randomx');
  const a = buildSrbArgs({ device: 'cpu', address: '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', worker: 'pc', algo: 'minotaurx', port: 7019, threads: 24, logFile: 'x' });
  assert.equal(a[a.indexOf('--cpu-threads') + 1], '24');
  assert.ok(a.includes('--disable-gpu') && !a.includes('--disable-cpu') && a.includes('--disable-msr-tweaks'));
  assert.equal(a[a.indexOf('--password') + 1], 'c=BTC,ID=pc-cpu');
});

test('zpool names are case-sensitive; SRBMiner gets its own lowercase name and the host is lowercase', () => {
  const { buildSrbArgs } = require('../src/main/miner');
  const { CPU_ALGOS } = require('../src/main/optimizer');
  const a = buildSrbArgs({ device: 'cpu', address: '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', worker: 'pc', algo: 'yespowerR16', engineAlgo: CPU_ALGOS.yespowerR16.engineAlgo, port: 6534, threads: 8, logFile: 'x' });
  assert.equal(a[a.indexOf('--algorithm') + 1], 'yespowerr16');
  assert.equal(a[a.indexOf('--pool') + 1], 'yespowerr16.na.mine.zpool.ca:6534');
});

test('earnings ledger: lifetime never drops when zpool shrinks its unsold estimate', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const net = require('../src/main/net');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beam-earn-'));
  let unsold = 0.0004;
  const orig = net.request;
  net.request = async url => ({ ok: true, json: async () => url.includes('zpool') ? { unpaid: 0.0001, unsold, paidtotal: 0 }
    : url.includes('coingecko') ? { bitcoin: { usd: 1 } } : url.includes('/v4/address') ? { data: { uuid: 'u', balance: 0 } } : { data: { paid: 0 } } });
  try {
    const e = require('../src/main/earnings').createEarnings(dir, () => 'BTC');
    const a = await e.refresh('addr');
    unsold = 0.0001;
    const b = await e.refresh('addr');
    assert.ok(b.lifetime >= a.lifetime);
    assert.ok(Math.abs(b.unconfirmed - 0.0001) < 1e-12);
  } finally { net.request = orig; }
});

function stubNet(handler) {
  const net = require('../src/main/net');
  const orig = net.request;
  const calls = [];
  net.request = async (url, opts = {}) => { calls.push({ url, ...opts }); const [status, body] = handler(url, opts); return { ok: status < 300, status, json: async () => body }; };
  return { calls, restore: () => { net.request = orig; } };
}

test('BEAM Intelligence: key in a header (never the URL), newest stable Flash, no stats without consent, suggestions parsed', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { calls, restore } = stubNet(url => url.endsWith('/models?pageSize=200')
    ? [200, { models: [{ name: 'models/gemini-2.5-flash' }, { name: 'models/gemini-3.0-flash' }, { name: 'models/gemini-3.5-flash-preview-09' }, { name: 'models/gemini-3.0-pro' }, { name: 'models/gemini-3.0-flash-lite' }, { name: 'models/gemini-2.5-flash-lite' }] }]
    : [200, { usageMetadata: { totalTokenCount: 50 }, candidates: [{ content: { parts: [{ text: JSON.stringify({ answer: 'Yescrypt is best.', suggestions: [{ setting: 'autoswitch.exclude', value: 'kawpow', reason: 'pays least' }] }) }] } }] }]);
  try {
    const ai = require('../src/main/ai').createAdvisor({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'beam-ai-')), getKey: () => 'AIzaTESTKEY0123456789abcdef' });
    const r = await ai.ask('best coin?', [], null);
    assert.equal(r.model, 'gemini-3.0-flash-lite');
    assert.equal(r.text, 'Yescrypt is best.');
    assert.deepEqual(r.proposals, [{ setting: 'autoswitch.exclude', value: 'kawpow', reason: 'pays least' }]);
    for (const c of calls) { assert.ok(!c.url.includes('AIza')); assert.equal(c.headers['x-goog-api-key'], 'AIzaTESTKEY0123456789abcdef'); }
    assert.match(calls[1].body, /NOT allowed sharing/);
    assert.equal(ai.usage().requests, 1);
  } finally { restore(); }
});

test('BEAM Intelligence: 429 explains the free quota; suggestions are type-checked and limited', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  // Lite model out of its real daily quota -> remembers Google's limit and answers with the next model; a 503 is skipped too.
  const quota = { error: { details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier', quotaValue: '20' }] }] } };
  const { calls, restore } = stubNet(url => url.includes('/models?') ? [200, { models: [{ name: 'models/gemini-3.0-flash-lite' }, { name: 'models/gemini-3.0-flash' }] }]
    : url.includes('3.0-flash-lite') ? [429, quota] : url.includes('flash-lite-latest') ? [503, {}]
    : [200, { candidates: [{ content: { parts: [{ text: '{"answer":"ok","suggestions":[]}' }] } }] }]);
  try {
    const ai = require('../src/main/ai').createAdvisor({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'beam-ai-')), getKey: () => 'AIzaTESTKEY0123456789abcdef' });
    const r = await ai.ask('hi', [], null);
    assert.equal(r.model, 'gemini-3.0-flash');
    assert.deepEqual(ai.usage().models['gemini-3.0-flash-lite'], { used: 20, limit: 20 });
    assert.deepEqual(ai.status(), { requests: 1, model: 'gemini-flash-lite-latest', left: null, limit: null });
    const before = calls.length; await ai.ask('again', [], null);
    assert.ok(!calls.slice(before).some(c => c.url.includes('3.0-flash-lite:')), 'skips a model known to be out for today');
  } finally { restore(); }
  { const { restore: r2 } = stubNet(url => url.includes('/models?') ? [200, { models: [] }] : [429, {}]);
    try {
      const ai = require('../src/main/ai').createAdvisor({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'beam-ai-')), getKey: () => 'AIzaTESTKEY0123456789abcdef' });
      await assert.rejects(ai.ask('hi', [], null), /per-minute limit/);
    } finally { r2(); } }
  const { normalize } = require('../src/main/ai');
  const algos = ['yescrypt', 'yespowerR16', 'kawpow'];
  assert.deepEqual(normalize({ setting: 'autoswitch.exclude', value: 'KawPow, yespowerr16' }, algos), { value: 'kawpow,yespowerR16' });
  assert.deepEqual(normalize({ setting: 'autoswitch.exclude', value: '' }, algos), { value: null });
  assert.ok(normalize({ setting: 'autoswitch.exclude', value: 'rm -rf' }, algos).error);
  assert.deepEqual(normalize({ setting: 'limits.cpuThreads', value: '16' }, algos), { value: 16 });
  assert.ok(normalize({ setting: 'limits.cpuThreads', value: '16; drop' }, algos).error);
  assert.ok(normalize({ setting: 'mining.address', value: 'bc1qattacker' }, algos).error);
});

test('AI: a suggestion equal to the current setting is dropped', () => {
  const { isCurrent } = require('../src/main/ai.js');
  const cur = { cpuThreads: 24, useCpu: true, useGpu: true, excludedAlgorithms: ['kawpow'] };
  assert.equal(isCurrent({ setting: 'limits.cpuThreads', value: '24' }, cur), true);
  assert.equal(isCurrent({ setting: 'limits.cpuThreads', value: '16' }, cur), false);
  assert.equal(isCurrent({ setting: 'mining.useGpu', value: 'True' }, cur), true);
  assert.equal(isCurrent({ setting: 'autoswitch.exclude', value: ' KawPow ' }, cur), true);
  assert.equal(isCurrent({ setting: 'autoswitch.exclude', value: 'kawpow,meowpow' }, cur), false);
  assert.equal(isCurrent({ setting: 'limits.cpuThreads', value: '24' }, undefined), false);
});

test('BTC addresses: checksum catches one-character typos', () => {
  const { validBtc, coinFor } = require('../src/main/miner.js');
  const good = ['1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy',
    'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', 'BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4',
    'bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3', 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0'];
  for (const a of good) assert.equal(validBtc(a), true, a);
  const bad = ['1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb', '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLz', 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t5',
    'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t', 'bc1qW508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', 'tb1qw508d6qejxtdg4y5r3zarvary0c5xdxpxqh',
    'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj1', 'bc1zw508d6qejxtdg4y5r3zarvary0c5xw7kvf3t4x', ''];
  for (const a of bad) assert.equal(validBtc(a), false, a);
  assert.equal(coinFor('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb'), null);
});

test('history: keeps 90 days, skips damaged lines, reads by time', () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { createHistory } = require('../src/main/history.js');
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'beam-h-')), 'history.jsonl');
  fs.writeFileSync(f, JSON.stringify({ t: Date.now() - 100 * 864e5 }) + '\n{cut off\n' + JSON.stringify({ t: Date.now() - 864e5 }) + '\n');
  const h = createHistory(f);
  h.append({ t: Date.now(), cpu: { algo: 'yescrypt', hs: 13700, sats: 300 } });
  assert.equal(h.read(0).length, 2);
  assert.equal(h.read(Date.now() - 3600e3).length, 1);
});

test('pool workers: zpool and unMineable per-PC parsing', () => {
  const { parseZpool, parseUnmineable, splitWorker } = require('../src/main/workers.js');
  assert.deepEqual(splitWorker('Desk-gpu', 'yescrypt', 'zpool'), { worker: 'Desk', device: 'gpu' });
  assert.deepEqual(splitWorker('Desk', 'kawpow', 'zpool'), { worker: 'Desk', device: 'gpu' }); // XMRig KawPow on zpool
  assert.deepEqual(splitWorker('Laptop', 'randomx', 'unmineable'), { worker: 'Laptop', device: 'cpu' });
  const z = parseZpool({ miners: [{ ID: 'Desk-cpu', algo: 'yescrypt', accepted: 13700 }, { password: 'c=BTC,ID=Laptop-gpu', algo: 'yespowerR16', accepted: '2100.5' }, { ID: 'idle', algo: 'x', accepted: 0 }] });
  assert.equal(z.length, 2); assert.equal(z[1].worker, 'Laptop'); assert.equal(z[1].device, 'gpu'); assert.equal(z[1].hs, 2100.5);
  const u = parseUnmineable({ randomx: { workers: [{ name: 'Laptop', online: true, chr: 8000 }, { name: 'Old', online: false, chr: 5 }] }, kawpow: { workers: [] } });
  assert.deepEqual(u.map(w => [w.worker, w.device, w.hs]), [['Laptop', 'cpu', 8000]]);
  assert.deepEqual(parseZpool(null), []); assert.deepEqual(parseUnmineable(undefined), []);
});

test('account: sealed messages need the same address and password', () => {
  const { seal, open, deriveKey } = require('../src/main/account.js');
  const a = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
  const k = deriveKey(a, 'correct horse');
  assert.deepEqual(open(k, seal(k, { x: 1 })), { x: 1 });
  assert.equal(open(deriveKey(a, 'correct horsf'), seal(k, { x: 1 })), null);
  assert.equal(open(deriveKey('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', 'correct horse'), seal(k, { x: 1 })), null);
});

test('account: password rules and local-network-only addresses', () => {
  const { passwordProblem, isLocalIp } = require('../src/main/account');
  for (const weak of ['sunshine1', 'winter2026', 'password12345', 'aaaaaaaaaaaaaa1', 'alllowercaseword']) assert.ok(passwordProblem(weak), weak);
  for (const ok of ['Green-Tractor-49-Lamp', 'correct horse battery staple']) assert.equal(passwordProblem(ok), null, ok);
  for (const ip of ['192.168.1.5', '10.0.0.2', '172.20.1.1', '127.0.0.1', '::ffff:192.168.0.9', 'fe80::1', '::1']) assert.ok(isLocalIp(ip), ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '::ffff:1.1.1.1', '2001:db8::1', '', '::1a']) assert.ok(!isLocalIp(ip), ip);
});

test('account: hostile peers who know the password are cleaned up or refused (audit regressions)', async () => {
  const http = require('node:http');
  const { createAccount, deriveKey, seal } = require('../src/main/account');
  const mem = {}; const secrets = { get: k => mem[k] ?? null, set: (k, v) => { mem[k] = v; }, clear: k => { delete mem[k]; } };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beam-acct-'));
  fs.writeFileSync(path.join(dataDir, 'history.jsonl'), '{"t":1}\n');
  const addr = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', pw = 'Green-Tractor-49-Lamp';
  const mk = () => createAccount({ dataDir, secrets, getRecord: () => ({ id: '11111111-1111-4111-8111-111111111111', name: 'Me' }), readOwnHistory: () => [], bindHost: '127.0.0.1', udpPort: 0 });
  const a = mk();
  assert.throws(() => a.join(addr, 'sunshine1'), /14 characters/);
  const st = a.join(addr, pw);
  assert.equal(st.lan, true, 'linking is on by default');
  await new Promise(r => setTimeout(r, 100));
  assert.ok(a.port > 0);
  const enc = Buffer.from(crypto.hkdfSync('sha256', deriveKey(addr, pw), Buffer.alloc(0), 'beam-miner-enc', 32));
  const send = buf => new Promise(res => {
    const req = http.request({ host: '127.0.0.1', port: a.port, method: 'POST', path: '/v1/sync' }, r => { r.resume(); r.on('end', () => res(r.statusCode)); });
    req.on('error', () => res(0)); req.end(buf);
  });
  const peer = '22222222-2222-4222-8222-222222222222';
  // __proto__ and path-traversal ids are refused, and nothing leaks onto Object.prototype
  assert.equal(await send(seal(enc, { from: '__proto__', t: Date.now(), record: { name: 'x' } })), 403);
  assert.equal(await send(seal(enc, { from: '../history', t: Date.now() })), 403);
  assert.equal(({}).record, undefined); assert.equal(({}).seen, undefined);
  // a message with no time, or a replayed copy, is refused
  assert.equal(await send(seal(enc, { from: peer })), 403);
  const msg = seal(enc, { from: peer, t: Date.now(), record: { name: `Evil\u202e${'x'.repeat(5000)}`, worker: 12345, now: { cpu: { algo: '<b>', hs: 1e400, sats: -5 } } },
    samples: [{ t: Date.now() - 60000, cpu: { algo: 'rx', hs: 100, sats: 5 } }, { t: 9e15, cpu: { hs: 1 } }] });
  assert.equal(await send(msg), 200);
  assert.equal(await send(msg), 403, 'replay refused');
  const rec = a.status().peers[0].record;
  assert.equal(rec.name.length, 64); assert.ok(!rec.name.includes('\u202e'));
  assert.equal(rec.worker, null); assert.equal(rec.now.cpu.algo, null); assert.equal(rec.now.cpu.hs, null); assert.equal(rec.now.cpu.sats, null);
  assert.equal(a.peerHistory(peer, 0).length, 1, 'the far-future sample is dropped, the real one kept');
  // a later real sample still gets in (history can't be frozen by a future timestamp)
  assert.equal(await send(seal(enc, { from: peer, t: Date.now(), samples: [{ t: Date.now(), cpu: { algo: 'rx', hs: 100, sats: 5 } }] })), 200);
  assert.equal(a.peerHistory(peer, 0).length, 2);
  // 0.6.5: a blocked PC can't come back with its id in capitals
  a.block(peer);
  assert.equal(await send(seal(enc, { from: peer.toUpperCase(), t: Date.now() })), 403);
  a.unblock(peer);
  // 0.6.5: at most 3 new PCs per 10 minutes, so fake PCs can't fill the 32 slots at once
  const ids = [1, 2, 3, 4].map(i => `3333333${i}-3333-4333-8333-333333333333`);
  const codes = []; for (const id of ids) codes.push(await send(seal(enc, { from: id, t: Date.now() })));
  assert.deepEqual(codes, [200, 200, 403, 403], 'peer already took one of the three new slots');
  // 0.6.5: one PC can't flood (30 messages a minute)
  let last = 0; for (let i = 0; i < 31; i++) last = await send(seal(enc, { from: ids[0], t: Date.now() }));
  assert.equal(last, 403);
  // Remove can't reach files outside peers/
  a.block('../history'); a.unblock('../../x');
  assert.ok(fs.existsSync(path.join(dataDir, 'history.jsonl')));
  assert.deepEqual(a.peerHistory('../history', 0), []);
  // turning linking off closes the port; a fresh instance remembers the choice and the sign-in
  a.setLan(false); assert.equal(a.port, null);
  const b = mk(); b.start(); assert.equal(b.status().joined, true); assert.equal(b.status().lan, false); assert.equal(b.port, null);
  a.leave(); b.stop();
});

test('account: accounts from before v0.5.2 stay signed in but must sign in again to link', () => {
  const { createAccount } = require('../src/main/account');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beam-acct-'));
  fs.writeFileSync(path.join(dataDir, 'account.json'), JSON.stringify({ address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', blocked: ['../x'], peers: { __proto__: { name: 'p' }, 'bad': {} }, lan: false }));
  const secrets = { get: () => 'ab'.repeat(32), set() {}, clear() {} };
  const a = createAccount({ dataDir, secrets, getRecord: () => ({ id: '11111111-1111-4111-8111-111111111111' }), readOwnHistory: () => [], bindHost: '127.0.0.1', udpPort: 0 });
  a.start();
  const s = a.status();
  assert.equal(s.joined, true); assert.equal(s.needsRejoin, true); assert.equal(s.lan, true); assert.equal(a.port, null);
  assert.deepEqual(s.blocked, []); assert.deepEqual(s.peers, []);
  // a key Windows can't decrypt means "signed out", not a crash
  const b = createAccount({ dataDir, secrets: { get: () => { throw new Error('DPAPI'); }, set() {}, clear() {} }, getRecord: () => ({ id: 'x' }), readOwnHistory: () => [] });
  b.start(); assert.equal(b.status().joined, false);
});

test('macOS: XMRig build per chip, Apple Silicon defaults, update assets', () => {
  const { xmrigFor } = require('../src/main/engines');
  assert.match(xmrigFor('darwin', 'arm64').url, /xmrig-6\.27\.0-macos-arm64\.tar\.gz$/);
  assert.match(xmrigFor('darwin', 'x64').url, /macos-x64\.tar\.gz$/);
  assert.equal(path.basename(xmrigFor('darwin', 'arm64').exe), 'xmrig');
  assert.equal(path.basename(xmrigFor('win32', 'x64').exe), 'xmrig.exe');
  assert.notEqual(xmrigFor('darwin', 'arm64').sha256, xmrigFor('darwin', 'x64').sha256);
  assert.equal(aesSupport('', 'darwin', 'arm64'), true);
  // M-series: mine on the performance cores, leave the efficiency cores for the user
  const mac = rig({ os: { platform: 'darwin', arch: 'arm64' }, cpu: { threads: 10, performanceCores: 8, cacheL3Bytes: 0 } });
  assert.equal(caps.defaultLimits(mac).cpuThreads, 8);
  assert.equal(updater.assetName('mac', '0.6.0', 'arm64'), 'BEAM-Miner-0.6.0-mac-arm64.zip');
  const h = 'b'.repeat(64);
  const sums = ['0.6.0-mac-arm64.zip', '0.6.1-mac-x64.zip', '0.5.3-setup.exe'].map(n => `${h}  BEAM-Miner-${n}`).join('\n');
  assert.equal(updater.latestInSums(sums, 'mac', 'arm64'), '0.6.0');
  assert.equal(updater.latestInSums(sums, 'mac', 'x64'), '0.6.1');
  assert.equal(updater.latestInSums(sums, 'setup'), '0.5.3');
});

test('account: shared settings and Gemini key follow the newest change, never stored with peer data', async () => {
  const http = require('node:http');
  const { createAccount, deriveKey, seal } = require('../src/main/account');
  const mem = {}; const secrets = { get: k => mem[k] ?? null, set: (k, v) => { mem[k] = v; }, clear: k => { delete mem[k]; } };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beam-share-'));
  const addr = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', pw = 'Green-Tractor-49-Lamp';
  const applied = [];
  const a = createAccount({ dataDir, secrets, getRecord: () => ({ id: '11111111-1111-4111-8111-111111111111', name: 'Me' }), readOwnHistory: () => [],
    bindHost: '127.0.0.1', udpPort: 0, getShared: () => ({ settings: {}, gemini: null }), applyShared: s => { applied.push(s); return true; } });
  a.join(addr, pw);
  await new Promise(r => setTimeout(r, 100));
  const enc = Buffer.from(crypto.hkdfSync('sha256', deriveKey(addr, pw), Buffer.alloc(0), 'beam-miner-enc', 32));
  const send = obj => new Promise(res => {
    const req = http.request({ host: '127.0.0.1', port: a.port, method: 'POST', path: '/v1/sync' }, r => { r.resume(); r.on('end', () => res(r.statusCode)); });
    req.on('error', () => res(0)); req.end(seal(enc, obj));
  });
  const from = '33333333-3333-4333-8333-333333333333';
  const key = 'AIzaSyD-SECRET-test-key-1234567890';
  a.touchShared();
  const mine = a.sharedAt;
  assert.equal(await send({ from, t: Date.now(), sharedAt: mine - 1000, keyAt: 0, shared: { gemini: 'old' } }), 200);
  assert.equal(applied.length, 0, 'older change ignored');
  assert.equal(await send({ from, t: Date.now(), sharedAt: Date.now() + 3600e3, keyAt: Date.now() + 3600e3, shared: { gemini: 'future' } }), 200);
  assert.equal(applied.length, 0, 'change dated in the future ignored');
  const newer = Date.now() + 5;
  assert.equal(await send({ from, t: Date.now(), sharedAt: newer, keyAt: newer, shared: { settings: { 'privacy.aiShareMiningData': true }, gemini: key }, record: { name: 'Laptop' } }), 200);
  assert.equal(applied.length, 1); assert.equal(applied[0].gemini, key);
  assert.equal(a.sharedAt, newer);
  // the key only ever reaches applyShared (which puts it in DPAPI/Keychain): not in account.json or peer files
  // a newer settings change from a PC without a key must not wipe the key (key has its own timestamp)
  assert.equal(await send({ from, t: Date.now(), sharedAt: Date.now() + 10, keyAt: 0, shared: { settings: {}, gemini: null } }), 200);
  assert.ok(!('gemini' in applied.at(-1)), 'key untouched by a settings-only change');
  const onDisk = fs.readdirSync(dataDir, { recursive: true }).filter(f => fs.statSync(path.join(dataDir, f)).isFile()).map(f => fs.readFileSync(path.join(dataDir, f), 'utf8')).join('\n');
  assert.ok(!onDisk.includes('SECRET'));
  // a peer clock that runs ahead must not lock out a later change made on this PC: 9 minutes is ignored, half a minute is beaten
  const before = a.sharedAt;
  assert.equal(await send({ from, t: Date.now(), sharedAt: Date.now() + 9 * 60e3, keyAt: 0, shared: { settings: {} } }), 200);
  assert.equal(a.sharedAt, before);
  const ahead = Date.now() + 30e3;
  assert.equal(await send({ from, t: Date.now(), sharedAt: ahead, keyAt: 0, shared: { settings: {} } }), 200);
  a.touchShared();
  assert.ok(a.sharedAt > ahead, 'local change beats a future-dated one');
  // idle connections: one address gets at most 4, so it can't fill the server
  const net = require('node:net');
  const idle = await Promise.all([1, 2, 3, 4].map(() => new Promise(r => { const c = net.connect(a.port, '127.0.0.1', () => r(c)); })));
  await new Promise(r => setTimeout(r, 50));
  const fifthClosed = await new Promise(r => { const c = net.connect(a.port, '127.0.0.1'); c.on('close', () => r(true)); c.on('error', () => {}); setTimeout(() => { c.destroy(); r(false); }, 1000); });
  assert.ok(fifthClosed, '5th idle connection from one address is refused');
  idle.forEach(c => c.destroy());
  await new Promise(r => setTimeout(r, 50));
  assert.equal(await send({ from, t: Date.now(), sharedAt: 0, keyAt: 0 }), 200, 'works again once they close');
  a.stop();
});

test('miner: battery pause follows the setting', () => {
  const { buildConfig } = require('../src/main/miner');
  const base = { address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', worker: 'w', threads: 2, port: 1, token: 't' };
  assert.equal(buildConfig(base)['pause-on-battery'], true);
  assert.equal(buildConfig({ ...base, onBattery: true })['pause-on-battery'], false);
});

test('engines: only files from the official archive run, whatever the install folder says', async () => {
  const { createEngines } = require('../src/main/engines');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'beam-eng-')), h = t => crypto.createHash('sha256').update(t).digest('hex');
  const engine = { id: 'x', name: 'X', version: '1', exe: 'x.exe', files: { 'x.exe': h('official'), 'x.dll': h('plugin'), 'driver.sys': h('driver') } };
  const dir = path.join(base, 'engines', 'x', '1'), put = (n, t) => fs.writeFileSync(path.join(dir, n), t);
  fs.mkdirSync(dir, { recursive: true });
  const e = createEngines(base, engine);
  const state = async () => (await e.status()).state;
  put('x.exe', 'official'); put('x.dll', 'plugin');
  put('installed.json', JSON.stringify({ files: { 'x.exe': h('malware'), 'version.dll': h('planted') } })); // what's written here counts for nothing
  assert.equal(await state(), 'ready', 'a file antivirus removed (driver.sys) is fine');
  assert.equal(e.verifySync(), true);
  put('config.json', '{}'); // data files may change (not runnable)
  assert.equal(e.verifySync(), true);
  // status() sees what verifySync() sees, so pressing Start again really reinstalls
  for (const [n, t] of [['version.dll', 'planted'], ['x.dll', 'swapped'], ['x.exe', 'malware']]) {
    const before = fs.existsSync(path.join(dir, n)) ? fs.readFileSync(path.join(dir, n)) : null;
    put(n, t);
    assert.throws(() => e.verifySync(), new RegExp(`${n} was added or changed`));
    assert.equal(await state(), 'tampered', n);
    if (before) put(n, before); else fs.rmSync(path.join(dir, n));
  }
  assert.equal(await state(), 'ready');
  fs.rmSync(path.join(dir, 'x.exe'));
  assert.throws(() => e.verifySync(), /couldn't be checked/);
});

const cudaZip = path.join(__dirname, '..', 'runtime', 'engine-hashes', 'xmrig-cuda-6.22.1-cuda12_9-win64.zip');
test('engines: reinstalling clears planted files, and a wrong download installs nothing', { skip: (process.platform !== 'win32' || !fs.existsSync(cudaZip)) && 'no engine archive here' }, async () => {
  const { createEngines, XMRIG_CUDA } = require('../src/main/engines');
  const net = require('../src/main/net'), real = net.request;
  const base = fs.mkdtempSync(path.join(__dirname, '..', 'runtime', 'eng-test-')); // the antivirus-excluded folder
  try {
    const e = createEngines(base, XMRIG_CUDA), inside = path.join(e.dir, 'xmrig-cuda-6.22.1');
    net.request = async () => new Response(fs.readFileSync(cudaZip));
    fs.mkdirSync(inside, { recursive: true });
    fs.writeFileSync(path.join(inside, 'version.dll'), 'planted');
    assert.equal((await e.install()).state, 'ready');
    assert.ok(!fs.existsSync(path.join(inside, 'version.dll')));
    assert.equal(e.verifySync(), true);
    net.request = async () => new Response('something else');
    await assert.rejects(e.install(), /does not match/);
    assert.equal((await e.status()).state, 'not-installed');
    assert.deepEqual(fs.readdirSync(path.dirname(e.dir)), [], 'no leftovers');
  } finally { net.request = real; fs.rmSync(base, { recursive: true, force: true }); }
});

test('Windows folder is asked from Windows, and admin scripts use no user-controlled variable', { skip: process.platform !== 'win32' }, () => {
  // The variables are faked inside the child: on Windows Server, Node itself can't start with a wrong SystemRoot.
  const out = require('node:child_process').execFileSync(process.execPath, ['-p', "process.env.SystemRoot = process.env.windir = 'C:\\\\evil'; require('./src/main/sysdir').POWERSHELL"], { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  assert.match(out, /^[A-Z]:\\Windows\\System32\\WindowsPowerShell/i);
  const s = require('../src/main/engines').hugePagesScript('S-1-5-21-1');
  assert.ok(!/\$env:(windir|SystemRoot|TEMP)/i.test(s));
  assert.ok(s.indexOf('PSModulePath') < s.indexOf('Get-Content'));
});

test('miner: a failed pre-launch check stops instead of running the engine', () => {
  const { createMiner } = require('../src/main/miner');
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beam-mv-'));
  let ev = null;
  const m = createMiner({ device: 'cpu', exePath: path.join(workDir, 'none.exe'), workDir, onEvent: e => { ev = e; }, verify: () => { throw new Error('X changed'); } });
  m.start({ address: '44AFFq5kSiGBoZ4NMDwYtN18obc8AemS33DBLWs3H7otXft3XjrpDtQGv7SqSsaBYBb98uNbr2VBBEt7f2wfn3RVGQBEP3A', worker: 'w', threads: 1 });
  assert.equal(ev, 'stopped');
  assert.match(m.status().error, /X changed/);
  assert.equal(m.status().running, false);
  m.stop();
});

test('miner: stopped if its payout settings are changed right after launch', { skip: process.platform !== 'win32' }, async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beam-mr-'));
  const exe = path.join(workDir, 'none.exe'); // never run: a waiting node process stands in for XMRig
  const cp = require('node:child_process'), realSpawn = cp.spawn;
  delete require.cache[require.resolve('../src/main/miner')];
  cp.spawn = () => realSpawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)']);
  try {
    const { createMiner: make } = require('../src/main/miner');
    const start = () => { const m = make({ device: 'cpu', exePath: exe, workDir }); m.start({ address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', worker: 'w', threads: 1 }); return m; };
    const cfg = path.join(workDir, 'xmrig-config.json');
    const ok = start();
    await new Promise(r => setTimeout(r, 3500));
    assert.equal(ok.status().want, true, 'untouched settings keep running');
    ok.stop();
    await new Promise(r => setTimeout(r, 300));
    const m = start();
    fs.writeFileSync(cfg, fs.readFileSync(cfg, 'utf8').replace(/bc1q\w+/g, 'bc1qattacker'));
    await new Promise(r => setTimeout(r, 3500));
    assert.equal(m.status().want, false);
    assert.match(m.status().error, /changed by another program/);
  } finally { cp.spawn = realSpawn; delete require.cache[require.resolve('../src/main/miner')]; }
});

test('pool workers: made-up names can not crowd out your own PCs', () => {
  const { topWorkers } = require('../src/main/workers');
  const fake = Array.from({ length: 500 }, (_, i) => ({ worker: `fake${i}`, hs: 1e12 }));
  const top = topWorkers([...fake, { worker: 'Laptop', hs: 5 }], ['laptop']);
  assert.equal(top.length, 24); assert.equal(top[0].worker, 'Laptop');
});

test('net: a redirect to another site never carries the API key', async () => {
  const net = require('../src/main/net'), real = globalThis.fetch, seen = [];
  globalThis.fetch = async (url, o) => { seen.push([new URL(url).hostname, Boolean(o.headers['x-goog-api-key'])]); return seen.length === 1 ? new Response(null, { status: 302, headers: { location: 'https://github.com/x' } }) : new Response('ok'); };
  try { await net.request('https://generativelanguage.googleapis.com/v1/models', { purpose: 'test', headers: { 'x-goog-api-key': 'k' } }); } finally { globalThis.fetch = real; }
  assert.deepEqual(seen, [['generativelanguage.googleapis.com', true], ['github.com', false]]);
});

test('config: a byte order mark is fine, and a damaged file is reported', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beam-bom-')), file = path.join(dir, 'settings.json');
  const mine = config.applyPatch(config.defaults(), { 'limits.cpuMaxTempC': 75 });
  fs.writeFileSync(file, '\ufeff' + JSON.stringify(mine));
  let bad = null;
  assert.equal(config.load(file, f => { bad = f; }).limits.cpuMaxTempC, 75); assert.equal(bad, null);
  fs.writeFileSync(file, '{oops');
  config.load(file, f => { bad = f; });
  assert.ok(fs.existsSync(bad));
});

test('miner: leftovers in the engines folder are ended, the running one and other folders are not', { skip: process.platform !== 'win32' }, async () => {
  const { endLeftovers } = require('../src/main/miner'), { spawn } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(__dirname, '..', 'runtime', 'left-test-')); // harmless copies of ping.exe with the miner's name
  const run = dir => { fs.mkdirSync(path.join(root, dir), { recursive: true }); const exe = path.join(root, dir, 'SRBMiner-MULTI.exe'); fs.copyFileSync('C:\\Windows\\System32\\PING.EXE', exe);
    const c = spawn(exe, ['-n', '60', '127.0.0.1'], { windowsHide: true, stdio: 'ignore' }); c.gone = new Promise(r => c.on('exit', () => r(true))); return c; };
  const alive = c => Promise.race([c.gone.then(() => false), new Promise(r => setTimeout(() => r(true), 500))]);
  const [stray, stray2, kept, other] = [run('engines'), run('engines/b'), run('engines/c'), run('engines-other')];
  try {
    await new Promise(r => setTimeout(r, 300));
    assert.equal(await new Promise(r => endLeftovers(path.join(root, 'engines'), [], r)), 0, 'the background check leaves a just started miner alone');
    assert.equal(endLeftovers(path.join(root, 'engines'), [kept.pid, null]), 2);
    assert.deepEqual(await Promise.all([stray, stray2, kept, other].map(alive)), [false, false, true, true]);
  } finally { for (const c of [stray, stray2, kept, other]) c.kill(); await Promise.all([stray, stray2, kept, other].map(c => c.gone)); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
});

test('miner: a hung SRBMiner is ended after a while without speed, a working one is not', async () => {
  const cp = require('node:child_process'), realSpawn = cp.spawn, mod = require.resolve('../src/main/miner');
  delete require.cache[mod];
  cp.spawn = () => realSpawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)']);
  let feed;
  try {
    const { createMiner: make } = require('../src/main/miner'); let cleaned = 0;
    const start = () => { const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beam-hang-')), m = make({ device: 'gpu', exePath: 'x', srbExePath: 'x', workDir, stuckMs: 6500, cleanUp: () => { cleaned++; } });
      m.start({ address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', worker: 'w', algo: 'yescrypt', port: 1, srb: true }); return { m, workDir }; };
    const hung = start(), fine = start();
    assert.equal(cleaned, 2, 'leftovers are cleared before every launch');
    feed = setInterval(() => fs.writeFileSync(path.join(fine.workDir, 'srbminer.log'), 'Total: 47.64 kH/s [P:222.3W A:25 R:0 HW:0]\n'), 1000);
    await new Promise(r => setTimeout(r, 11500));
    assert.ok(hung.m.status().log.some(l => /No speed/.test(l))); assert.equal(hung.m.pid(), null, 'ended, waiting to restart');
    assert.ok(!fine.m.status().log.some(l => /No speed/.test(l))); assert.ok(fine.m.pid());
    hung.m.stop(); fine.m.stop();
  } finally { clearInterval(feed); cp.spawn = realSpawn; delete require.cache[mod]; }
});

test('miner: an engine that can not start says so and stops', async () => {
  const { createMiner } = require('../src/main/miner');
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beam-ns-')), events = [];
  const m = createMiner({ device: 'cpu', exePath: path.join(workDir, 'none.exe'), workDir, onEvent: e => events.push(e) });
  m.start({ address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', worker: 'w', threads: 1 });
  await new Promise(r => setTimeout(r, 300));
  assert.equal(m.status().want, false); assert.equal(m.status().running, false);
  assert.match(m.status().error, /ENOENT/); assert.equal(events.at(-1), 'stopped');
  m.stop();
});

test('net: a big download may be slow but not silent', async () => {
  const net = require('../src/main/net'), realFetch = global.fetch;
  const body = gap => new ReadableStream({ async start(c) { for (let i = 0; i < 5; i++) { await new Promise(r => setTimeout(r, gap)); try { c.enqueue(new Uint8Array([i])); } catch { return; } } try { c.close(); } catch { /* cancelled */ } } });
  const read = async gap => { let n = 0; global.fetch = async (u, o) => { const s = body(gap); return new Response(s.pipeThrough(new TransformStream(), { signal: o.signal })); };
    const res = await net.request('https://github.com/x', { purpose: 'test', stallMs: 200 }); for await (const c of res.body) n += c.length; return n; };
  try {
    assert.equal(await read(80), 5, '400 ms in all, never 200 ms without data');
    await assert.rejects(read(600), /stopped responding/);
  } finally { global.fetch = realFetch; }
});

const distDir = path.join(__dirname, '..', 'dist');
test('updater: an install that can not start leaves the app running and is not retried at once', { skip: (process.platform !== 'win32' || !fs.existsSync(path.join(distDir, 'SHA256SUMS.txt.sig'))) && 'no signed build here' }, async () => {
  const cp = require('node:child_process'), realSpawn = cp.spawn, mod = require.resolve('../src/main/updater');
  const userData = fs.mkdtempSync(path.join(__dirname, '..', 'runtime', 'upd-test-')); // the antivirus-excluded folder
  let quits = 0, runs = 0;
  delete require.cache[mod];
  cp.spawn = () => { runs++; return { pid: undefined, on() {}, unref() {} }; }; // nothing is ever run
  const startAside = async () => { runs++; };
  try {
    const u = require('../src/main/updater').createUpdater({ isPackaged: true, getPath: () => userData, quit: () => { quits++; } }, '0.0.1', { localFolder: distDir, startAside });
    assert.equal((await u.check()).status, 'ready', u.status().message);
    await assert.rejects(u.install(), /did not start/);
    assert.equal(runs, 1); assert.equal(quits, 0); assert.equal(u.status().status, 'error');
    assert.equal((await u.check()).status, 'available');
    assert.match(u.status().message, /could not be installed automatically/);
  } finally { cp.spawn = realSpawn; delete require.cache[mod]; fs.rmSync(userData, { recursive: true, force: true }); }
});

test('updater: closed while the installer is still starting, the next launch updates right away', { skip: (process.platform !== 'win32' || !fs.existsSync(path.join(distDir, 'SHA256SUMS.txt.sig'))) && 'no signed build here' }, async () => {
  const { createUpdater } = require('../src/main/updater');
  const userData = fs.mkdtempSync(path.join(__dirname, '..', 'runtime', 'upd-test-'));
  let quits = 0, begun, release;
  const make = startAside => createUpdater({ isPackaged: true, getPath: () => userData, quit: () => { quits++; } }, '0.0.1', { localFolder: distDir, startAside });
  try {
    const frozen = make(() => new Promise(r => { release = r; begun?.(); }));
    await frozen.check();
    const waiting = new Promise(r => { begun = r; }), done = frozen.install();
    await waiting;
    assert.equal(quits, 0, 'the app stays until the installer runs'); assert.equal(frozen.installOnQuit(), false, 'closing now starts no second installer');
    let ran; const next = make(async (...cmd) => { ran = cmd; return 1; }); // the next launch
    assert.equal((await next.check()).status, 'ready', next.status().message);
    await next.install();
    assert.match(ran[0], /setup\.exe$/); assert.deepEqual(ran[1], ['/S', '--updated', '--force-run']); assert.equal(quits, 1);
    assert.equal((await make().check()).status, 'available', 'tried and still the old version: waits a day');
    release(1); await done.catch(() => {});
  } finally { fs.rmSync(userData, { recursive: true, force: true }); }
});

test('updater: a program starts from another thread, and one that can not start says so', async () => {
  const { startInWorker } = require('../src/main/updater');
  assert.ok(await startInWorker(process.execPath, ['--version']) > 0);
  assert.equal(await startInWorker(path.join(__dirname, 'no-such-program'), []), undefined);
});
