// The Mac release check must catch tampering anywhere in the bundle. Needs a real Mac build in dist-mac (skipped otherwise).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const v = require('../scripts/verify-mac-build');
const { readZip } = require('../scripts/lib/zipread');

const version = require('../package.json').version;
const dir = path.join(__dirname, '..', 'dist-mac');
const zip = path.join(dir, `BEAM-Miner-${version}-mac-arm64.zip`);
const have = fs.existsSync(zip) && fs.existsSync(path.join(__dirname, '..', 'runtime', 'electron-cache'));

test('mac build verification checks signatures, seal lists and plists in full', { skip: !have && 'no dist-mac build here' }, t => {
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
  // Signature details: an entitled identifier, leftover policy bits, a page hash, a seal list that hides a file.
  assert.match(check(f => edit(f, MAIN, b => { const at = b.indexOf(Buffer.from([0xfa, 0xde, 0x0c, 0x02])); b[at + 87] = 5; })), /unexpected code signature fields/);
  assert.match(check(f => edit(f, MAIN, b => { const at = b.indexOf(Buffer.from([0xfa, 0xde, 0x0c, 0x02])); b[at + b.readUInt32BE(at + 4) - 1] ^= 1; })), /signature does not match the file/);
  const SEAL = 'Contents/_CodeSignature/CodeResources';
  const sealed = fn => check(f => { const e = f.get(SEAL); e.data = Buffer.from(fn(e.data.toString('utf8'))); });
  assert.match(sealed(x => x.replace('<key>^Resources/</key>', '<key>^Resources/x</key>')), /non-standard seal rules/);
  assert.match(sealed(x => x.replace(/<key>hash2<\/key>\s*<data>\s*./, m => m.slice(0, -1) + (m.at(-1) === 'A' ? 'B' : 'A'))), /CodeResources: wrong entry/);
  assert.match(sealed(x => x + '<!-- hidden -->'), /plist refused/);
  assert.match(check(f => f.set('Contents/Resources/_CodeSignature/CodeResources', { data: Buffer.from('payload'), exec: false })), /_CodeSignature\/CodeResources: not part of/);
  // Two readings of one plist: a key hidden in a comment, or listed twice.
  const info = fn => check(f => { const e = f.get('Contents/Info.plist'); e.data = Buffer.from(fn(e.data.toString('utf8'))); });
  assert.match(info(x => x.replace('<key>CFBundleName</key>', '<key><!--CFBundleName-->LSEnvironment</key><string>x</string><key>CFBundleName</key>')), /plist refused/);
  assert.match(info(x => x.replace('<key>CFBundleName</key>', '<key>CFBundleName</key><string>x</string><key>CFBundleName</key>')), /duplicate/);
});
