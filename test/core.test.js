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
  const { config: c, rejected } = config.sanitize({ limits: { cpuMaxPercent: 500, gpuMaxTempC: 70 }, evil: { wallet: 'x' }, startup: { launchOnLogin: 'yes' } });
  assert.equal(c.limits.cpuMaxPercent, 50);
  assert.equal(c.limits.gpuMaxTempC, 70);
  assert.equal(c.startup.launchOnLogin, false);
  assert.equal(c.evil, undefined);
  assert.deepEqual(rejected.sort(), ['limits.cpuMaxPercent', 'startup.launchOnLogin']);
});

test('config: applyPatch validates, load/save round-trips, corrupt file falls back', () => {
  const base = config.defaults();
  assert.throws(() => config.applyPatch(base, { 'limits.cpuMaxTempC': 120 }), /Invalid/);
  assert.throws(() => config.applyPatch(base, { 'mining.devFee': 1 }), /Unknown/);
  const next = config.applyPatch(base, { 'limits.cpuThreads': null, 'limits.cpuMaxPercent': 75 });
  assert.equal(base.limits.cpuMaxPercent, 50, 'original untouched');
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
