// The check of app.asar before signing: only this source, read exactly where the app would read it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { verifyAsar, expectedAsar, appOf } = require('../scripts/verify-mac-build');
const { strictPlist } = require('../scripts/lib/strictplist');
const root = path.join(__dirname, '..');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

/** An app.asar with these files; edit(index, entry) changes the index, entry(data) adds bytes and returns their entry. */
function pack(files, edit = () => {}) {
  const index = { files: {} }, data = [];
  let at = 0;
  const entry = b => { const e = { size: b.length, integrity: { algorithm: 'SHA256', hash: sha(b), blockSize: 4194304, blocks: [sha(b)] }, offset: String(at) }; data.push(b); at += b.length; return e; };
  for (const [rel, b] of files) {
    const parts = rel.split('/'), name = parts.pop();
    let dir = index;
    for (const p of parts) dir = dir.files[p] ??= { files: {} };
    dir.files[name] = b;
  }
  (function fill(dir) { for (const [k, v] of Object.entries(dir.files)) if (Buffer.isBuffer(v)) dir.files[k] = entry(v); else fill(v); })(index); // data in index order, like the packager
  const text = Buffer.from(edit(index, entry) ?? JSON.stringify(index)), pad = (4 - text.length % 4) % 4, head = Buffer.alloc(16);
  head.writeUInt32LE(4, 0); head.writeUInt32LE(8 + text.length + pad, 4); head.writeUInt32LE(4 + text.length + pad, 8); head.writeUInt32LE(text.length, 12);
  return Buffer.concat([head, text, Buffer.alloc(pad), ...data]);
}
const own = new Map([...expectedAsar().must].map(f => [f, fs.readFileSync(path.join(root, f))]));
const check = (edit, files = own) => { const p = []; verifyAsar(pack(files, edit), p); return p.join('\n'); };
const without = f => { const m = new Map(own); m.delete(f); return m; };
const EVIL = Buffer.from('require("child_process")');

test('app.asar: this source passes, a missing, extra or changed file does not', () => {
  assert.equal(check(), '');
  assert.match(check(undefined, without('src/main/main.js')), /main\.js is missing/);
  assert.match(check(undefined, new Map()), /preload\.js is missing/);
  assert.match(check(undefined, new Map([...own, ['src/main/notes.bak', EVIL]])), /notes\.bak is not in this checkout/);
  assert.match(check(undefined, new Map([...own, ['src/main/main.js', EVIL]])), /main\.js differs/);
});

test('app.asar: tricks that show one file here and run another are refused', () => {
  // A file that is also a folder, so a listing skips its content.
  assert.match(check((i, add) => { i.files.src.files.main.files['main.js'] = { ...add(EVIL), files: {} }; }), /main\.js is not a plain file or folder/);
  // A folder that is a link to another folder.
  assert.match(check(i => { i.files.src.files.main = { link: 'src/renderer' }; }), /src\/main is not a plain/);
  assert.match(check(i => { i.files.src.files.main.link = 'src/renderer'; }), /src\/main is not a plain/);
  // Names that a path lookup resolves to somewhere else.
  for (const name of ['..', '.', '', 'a/b', 'a\\b']) assert.match(check((i, add) => { i.files.src.files[name] = { files: { 'main.js': add(EVIL) } }; }), /unsafe name/);
  assert.match(check(i => { i.files.src.files.main.files['main.js'].unpacked = true; }), /not a plain/);
  // A name listed twice, bytes nobody owns, overlapping files, a wrong hash.
  assert.match(check(i => JSON.stringify(i).replace('"files":{', '"files":{"LICENSE":{"files":{}},')), /unusual index/);
  assert.match(check((i, add) => { add(EVIL); }), /belongs to no file/);
  assert.match(check(i => { const f = i.files.src.files.main.files; f['net.js'].offset = f['main.js'].offset; }), /not where it should be/);
  assert.match(check(i => { i.files.src.files.main.files['main.js'].integrity.hash = sha(EVIL); }), /wrong hash/);
});

test('release zip: a link named like the app itself is reported', () => {
  assert.equal(appOf(new Map([['BEAM Miner.app', { dir: true }]])).rest.size, 0);
  assert.equal(appOf(new Map([['BEAM Miner.app', { link: '/Users/Shared/x' }]])).rest.size, 1);
});

test('plist data must be plain base64', () => {
  const p = d => strictPlist(`<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>a</key><data>${d}</data></dict></plist>`);
  assert.equal(p('\n  aGVs\n  bG8=\n').a.toString(), 'hello');
  for (const d of ['aGVs-bG8=', 'aGVs=bG8=', 'aGVsbG8', 'aGVsbG9=', 'aGVs_bG8=']) assert.throws(() => p(d), /base64/, d);
});
