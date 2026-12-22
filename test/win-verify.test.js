// The Windows release check must catch tampering inside the installers. Needs a Windows build in dist (skipped otherwise).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const version = require('../package.json').version;
const setup = path.join(__dirname, '..', 'dist', `BEAM-Miner-${version}-setup.exe`);
const have = process.platform === 'win32' && fs.existsSync(setup) && fs.existsSync(path.join(__dirname, '..', 'runtime', 'electron-cache'));

test('windows build verification catches tampering inside the installer', { skip: !have && 'no dist build here' }, t => {
  const v = require('../scripts/verify-win-build');
  const original = v.unpack(setup), electron = v.official(), EXE = 'BEAM Miner.exe';
  const check = mutate => { const f = new Map(original); mutate(f); return v.verifyWinApp('t', f, electron).filter(l => !/(differs from|is not in) this checkout/.test(l)).join('\n'); };
  const edit = (f, rel, fn) => { const b = Buffer.from(f.get(rel)); fn(b); f.set(rel, b); };
  assert.equal(check(() => {}), '', 'untouched build passes');
  if (v.verifyWinApp('t', original, electron).length) t.diagnostic('dist was built from older source: app.asar differences ignored');
  assert.match(check(f => edit(f, 'ffmpeg.dll', b => { b[5000] ^= 1; })), /ffmpeg.dll: differs/);
  assert.match(check(f => f.set('version.dll', Buffer.from('x'))), /version.dll: not part of/);
  assert.match(check(f => f.set('resources/app/package.json', Buffer.from('{}'))), /not part of/);
  assert.match(check(f => f.delete('vulkan-1.dll')), /vulkan-1.dll: missing/);
  assert.match(check(f => edit(f, EXE, b => { b[0x2000] ^= 1; })), /\.text differs/);
  assert.match(check(f => edit(f, EXE, b => { b[b.indexOf('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX') + 34] = 0x31; })), /fuses are 1/);
  assert.match(check(f => edit(f, EXE, b => { b[b.lastIndexOf('"value":"') + 12] ^= 1; })), /hash built into the exe/);
  assert.match(check(f => f.set(EXE, Buffer.concat([f.get(EXE), Buffer.from('extra')]))), /data after the program/);
  assert.match(check(f => edit(f, 'resources/elevate.exe', b => { b[900] ^= 1; })), /elevate.exe/);
  assert.match(check(f => edit(f, 'resources/app.asar', b => { b[b.length - 10] ^= 1; })) + v.verifyWinApp('t', new Map([...original, ['resources/app.asar', (() => { const b = Buffer.from(original.get('resources/app.asar')); b[b.length - 10] ^= 1; return b; })()]]), electron).join('\n'), /app.asar: .* differs/);
});
