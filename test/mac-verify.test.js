// The Mac release check must catch tampering anywhere in the bundle. Needs a real Mac build in dist-mac (skipped otherwise).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const v = require('../scripts/verify-mac-build');
const { readZip } = require('../scripts/lib/zipread');
const { readDmg, readDisk } = require('../scripts/lib/dmgread');

const version = require('../package.json').version;
const dir = path.join(__dirname, '..', 'dist-mac');
const zip = path.join(dir, `BEAM-Miner-${version}-mac-arm64.zip`);
const have = fs.existsSync(zip) && fs.existsSync(path.join(__dirname, '..', 'runtime', 'electron-cache'));

test('mac build verification catches tampering outside app.asar', { skip: !have && 'no dist-mac build here' }, t => {
  const original = v.appOf(readZip(zip)).files; // read once; edit() copies only the file it changes
  const fresh = () => new Map([...original].map(([k, x]) => [k, { ...x }]));
  const check = mutate => { const f = fresh(); mutate(f); return v.verifyApp('t', f, 'arm64').join('\n'); };
  const edit = (f, rel, fn) => { const e = f.get(rel); e.data = Buffer.from(e.data); fn(e.data); };
  const FW = 'Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework';
  const MAIN = 'Contents/MacOS/BEAM Miner';
  // An older build here may state another minimum macOS; only this test allows that, the release check doesn't.
  require('../package.json').build.mac.minimumSystemVersion = original.get('Contents/Info.plist').data.toString().match(/LSMinimumSystemVersion<\/key>\s*<string>([\d.]+)/)[1];
  const base = check(() => {});
  // The build only matches the commit it was made from: with source edits since then, there's nothing to compare yet.
  const stale = base.split('\n').filter(l => l && !/(differs from|is not in) this checkout/.test(l));
  assert.deepStrictEqual(stale, [], 'untouched build passes');
  if (base) t.diagnostic('dist-mac was built from older source: app.asar differences ignored');
  assert.match(check(f => edit(f, 'Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/libffmpeg.dylib', b => { b[5000] ^= 1; })), /libffmpeg.dylib: binary differs/);
  assert.match(check(f => f.set('Contents/Resources/app/package.json', { data: Buffer.from('{}'), exec: false })), /Resources\/app\/package.json: not part of/);
  assert.match(check(f => f.set('Contents/Frameworks/evil.dylib', { data: Buffer.from('x'), exec: true })), /evil.dylib: not part of/);
  assert.match(check(f => edit(f, FW, b => { const at = b.indexOf('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX') + 34; b[at] = 0x31; })), /fuses are 1/);
  assert.match(check(f => edit(f, MAIN, b => { const at = b.indexOf(Buffer.from('disable-library-validation\x01\x01\xff', 'latin1')); b[at + 28] = 0; })), /DER entitlements differ/);
  assert.match(check(f => edit(f, MAIN, b => { const at = b.indexOf(Buffer.from([0xfa, 0xde, 0x0c, 0x02])); b[at + 13] &= ~1; })), /hardened runtime/);
  assert.match(check(f => { const e = f.get('Contents/Info.plist'); const x = e.data.toString('utf8'); const i = x.lastIndexOf('</dict>'); e.data = Buffer.from(x.slice(0, i) + '<key>LSEnvironment</key><dict><key>DYLD_INSERT_LIBRARIES</key><string>/tmp/x</string></dict>' + x.slice(i)); }), /Info.plist: plist refused: duplicate/);
  assert.match(check(f => edit(f, 'Contents/Resources/app.asar', b => { b[b.length - 10] ^= 1; })), /app.asar: .* differs|Info.plist differs/);
  assert.match(check(f => { f.get('Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/resources.pak').exec = true; }), /executable bit differs/);
  assert.match(check(f => f.delete('Contents/Frameworks/Squirrel.framework/Versions/A/Squirrel')), /Squirrel: missing/);

  // The dmg must hold exactly the verified app.
  const dmg = path.join(dir, 'BEAM-Miner-mac-arm64.dmg');
  const entries = readDmg(dmg), files = fresh();
  assert.deepStrictEqual(v.verifyDmg(dmg, files, entries), []);
  const extra = new Map(entries); extra.set('.hidden-tool', { data: Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 7, 0, 0, 1]), exec: true });
  assert.match(v.verifyDmg(dmg, files, extra).join('\n'), /hidden-tool/);
  const swapped = new Map(entries); swapped.set(`BEAM Miner.app/${MAIN}`, { data: Buffer.from('x'), exec: true });
  assert.match(v.verifyDmg(dmg, files, swapped).join('\n'), /differs from the verified zip/);
});
