// SPDX-License-Identifier: GPL-3.0-or-later
// Before the release key signs the Windows files, check what is inside them: the setup and the portable exe must hold
// official Electron (hash-pinned zip) byte for byte, our exe may differ from electron.exe only in its icon/version
// resources and the fuses we set, and app.asar must be this checkout, with its hash built into the exe.
// Not covered: the small NSIS installer program around it, which electron-builder compiles on this PC.
// Usage: node scripts/verify-win-build.js <folder with the setup and portable exe>   (exits 1 on any difference)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { sys32 } = require('../src/main/sysdir');
const { readZip } = require('./lib/zipread');
const { verifyAsar, fuseWire, expectedFuses, APP_UPDATE_YML } = require('./verify-mac-build');

const root = path.join(__dirname, '..');
const pkg = require('../package.json');
const ELECTRON = require('electron/package.json').version;
const EXE = `${pkg.build.productName}.exe`;
const ELEVATE = '9b1fbf0c11c520ae714af8aa9af12cfd48503eedecd7398d8992ee94d1b4dc37'; // elevate.exe from electron-builder's nsis-3.0.4.1
const hash = b => crypto.createHash('sha256').update(b).digest('hex');

function official() {
  const name = `electron-v${ELECTRON}-win32-x64.zip`, want = require('electron/checksums.json')[name];
  const file = path.join(root, 'runtime', 'electron-cache', name);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    execFileSync('curl', ['-fsSL', '-o', file, `https://github.com/electron/electron/releases/download/v${ELECTRON}/${name}`], { stdio: 'inherit' });
  }
  if (!want || hash(fs.readFileSync(file)) !== want) throw new Error(`${name} does not match Electron's published checksum`);
  return readZip(file);
}

/** PE file: header with the parts a resource edit changes blanked out, and every section's bytes by name. */
function pe(buf) {
  const at = buf.readUInt32LE(0x3c);
  if (buf.toString('latin1', at, at + 4) !== 'PE\0\0' || buf.readUInt16LE(at + 24) !== 0x20b) throw new Error('not a 64-bit Windows program');
  const n = buf.readUInt16LE(at + 6), opt = at + 24, table = opt + buf.readUInt16LE(at + 20);
  const head = Buffer.from(buf.subarray(0, table));
  for (const [o, len] of [[8, 4], [56, 4], [64, 4], [112 + 2 * 8, 8], [112 + 4 * 8, 8], [112 + 5 * 8, 8]]) head.fill(0, opt + o, opt + o + len); // data size, image size, checksum; resource, signature and relocation tables
  const sections = new Map();
  let end = 0;
  for (let i = 0; i < n; i++) {
    const s = table + i * 40, name = buf.toString('latin1', s, s + 8).replace(/\0+$/, ''), size = buf.readUInt32LE(s + 16), off = buf.readUInt32LE(s + 20);
    if (sections.has(name)) throw new Error(`two ${name} sections`);
    sections.set(name, { data: buf.subarray(off, off + size), vsize: buf.readUInt32LE(s + 8), va: buf.readUInt32LE(s + 12), flags: buf.readUInt32LE(s + 36) });
    end = Math.max(end, off + size);
  }
  return { head, sections, tail: buf.subarray(end) };
}

function verifyExe(got, want, asarHash) {
  const bad = [], a = pe(got), b = pe(want);
  if (!a.head.equals(b.head)) bad.push('program header differs from official Electron');
  if ([...a.sections.keys()].join() !== [...b.sections.keys()].join()) return [...bad, 'sections differ from official Electron'];
  if (a.tail.length) bad.push('data after the program');
  for (const [name, s] of a.sections) {
    const w = b.sections.get(name);
    if (s.flags !== w.flags || (name !== '.reloc' && s.va !== w.va)) bad.push(`${name} differs from official Electron`);
    if (name === '.rsrc') continue;
    const g = Buffer.from(s.data), o = Buffer.from(w.data), fg = fuseWire(g), fo = fuseWire(o);
    if (fg || fo) {
      if (!fg || !fo || fg.at !== fo.at || fg.len !== fo.len || fg.version !== fo.version) { bad.push('fuse block differs from official Electron'); continue; }
      if (fg.wire !== expectedFuses(fo.wire)) bad.push(`fuses are ${fg.wire}, expected ${expectedFuses(fo.wire)}`);
      g.fill(0, fg.at, fg.at + fg.len); o.fill(0, fo.at, fo.at + fo.len);
    }
    if (s.vsize !== w.vsize || !g.equals(o)) bad.push(`${name} differs from official Electron`);
  }
  const res = a.sections.get('.rsrc').data.toString('latin1');
  const integrity = [...res.matchAll(/\[\{"file":"[^\]]*\}\]/g)].map(m => m[0]);
  if (integrity.length !== 1 || integrity[0] !== JSON.stringify([{ file: 'resources\\app.asar', alg: 'SHA256', value: asarHash }])) bad.push('the app.asar hash built into the exe is wrong');
  if (/requireAdministrator|highestAvailable/.test(res)) bad.push('the exe asks for administrator rights');
  return bad;
}

/** files: Map(path with / -> bytes) of an unpacked app. */
function verifyWinApp(label, files, electron = official()) {
  const bad = [], seen = new Set();
  const asarFile = files.get('resources/app.asar');
  const asarHash = asarFile ? verifyAsar(asarFile, bad) : (bad.push('no app.asar'), null);
  const renamed = { [EXE]: 'electron.exe', 'LICENSE.electron.txt': 'LICENSE' };
  for (const [rel, data] of files) {
    if (rel === 'resources/app.asar') continue;
    if (rel === 'resources/app-update.yml') { if (data.toString('utf8') !== APP_UPDATE_YML) bad.push(`${rel}: unexpected content`); continue; }
    if (rel === 'resources/elevate.exe') { if (hash(data) !== ELEVATE) bad.push(`${rel}: not electron-builder's file`); continue; }
    const name = renamed[rel] ?? rel, o = electron.get(name)?.data;
    seen.add(name);
    if (!o || rel === 'electron.exe') { bad.push(`${rel}: not part of Electron or BEAM Miner`); continue; }
    if (rel === EXE) { try { bad.push(...verifyExe(data, o, asarHash).map(x => `${rel}: ${x}`)); } catch (err) { bad.push(`${rel}: ${err.message}`); } continue; }
    if (!data.equals(o)) bad.push(`${rel}: differs from official Electron`);
  }
  for (const [name, v] of electron) if (v.data && !seen.has(name) && !['version', 'resources/default_app.asar'].includes(name)) bad.push(`${name}: missing`);
  return bad.map(b => `${label}: ${b}`);
}

/** The app files inside an installer: exactly one 7z archive, unpacked with Windows' own tar. */
function unpack(exe) {
  const buf = fs.readFileSync(exe), magic = Buffer.from('377abcaf271c', 'hex'), found = [];
  for (let at = buf.indexOf(magic); at >= 0; at = buf.indexOf(magic, at + 1)) {
    const len = 32 + Number(buf.readBigUInt64LE(at + 12)) + Number(buf.readBigUInt64LE(at + 20));
    if (at + len <= buf.length && len > 1024) found.push([at, len]);
  }
  if (found.length !== 1) throw new Error(`expected one app archive inside, found ${found.length}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beam-win-')), out = path.join(tmp, 'x');
  try {
    fs.writeFileSync(path.join(tmp, 'app.7z'), buf.subarray(found[0][0], found[0][0] + found[0][1]));
    fs.mkdirSync(out);
    execFileSync(sys32('tar.exe'), ['-xf', path.join(tmp, 'app.7z'), '-C', out]);
    const files = new Map();
    const walk = rel => { for (const e of fs.readdirSync(path.join(out, rel), { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(r); else if (e.isFile()) files.set(r, fs.readFileSync(path.join(out, r))); else throw new Error(`${r} is a link`); } };
    walk('');
    return files;
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function verifyWinFolder(dir) {
  const bad = [], electron = official(), known = ['setup', 'portable'].map(k => `BEAM-Miner-${pkg.version}-${k}.exe`);
  for (const name of known) {
    if (!fs.existsSync(path.join(dir, name))) { bad.push(`missing ${name}`); continue; }
    try { bad.push(...verifyWinApp(name, unpack(path.join(dir, name)), electron)); } catch (err) { bad.push(`${name}: ${err.message}`); }
  }
  const copy = path.join(dir, 'BEAM-Miner-Setup.exe'); // the website's link: the same setup under a fixed name
  if (fs.existsSync(copy) && hash(fs.readFileSync(copy)) !== hash(fs.readFileSync(path.join(dir, known[0])))) bad.push('BEAM-Miner-Setup.exe is not the setup exe');
  for (const f of fs.readdirSync(dir)) if (/\.exe$/i.test(f) && f !== 'BEAM-Miner-Setup.exe' && !known.includes(f)) bad.push(`${f}: unexpected build file`);
  return bad;
}

if (require.main === module) {
  const bad = verifyWinFolder(path.resolve(process.argv[2]));
  if (bad.length) { console.error(`The Windows build does not match official Electron + this checkout:\n  ${bad.slice(0, 40).join('\n  ')}`); process.exit(1); }
  console.log(`Windows build verified (official Electron ${ELECTRON} files, fuses, app code, both installers).`);
}
module.exports = { verifyWinFolder, verifyWinApp, unpack, official };
