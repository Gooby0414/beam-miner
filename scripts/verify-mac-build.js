// SPDX-License-Identifier: GPL-3.0-or-later
// Before the release key signs a Mac build made on GitHub's runner, check ALL of it, so a tampered runner can't get a
// signature:
//   - every file outside app.asar is the official Electron release (hash-pinned zip), byte for byte; Mach-O binaries may
//     differ only in their ad-hoc code signature and, in Electron Framework, the fuse bytes we set;
//   - fuses, entitlements and the hardened-runtime flag are exactly what package.json asks for;
//   - every signature is recomputed: the hashes in it must match the files, and the seal lists hold the standard rules;
//   - Info.plist is Electron's with only our name/id/version/asar-hash changes, and the asar hash matches the asar;
//   - every file in app.asar is this checkout, and nothing else is in the bundle;
//   - each dmg holds exactly the verified zip's app, plus the Applications link and Finder layout files.
// Usage: node scripts/verify-mac-build.js <folder with the mac zips and dmgs>   (exits 1 on any difference)
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { readZip } = require('./lib/zipread');
const { readDmg } = require('./lib/dmgread');
const { strictPlist } = require('./lib/strictplist');

const root = path.join(__dirname, '..');
const pkg = require('../package.json');
const ELECTRON = require('electron/package.json').version;
const APP = `${pkg.build.productName}.app`;
const hash = b => crypto.createHash('sha256').update(b).digest('hex');

// --- official Electron, pinned by the checksums shipped in the electron package (from package-lock) ---
/** Electron's own zip, downloaded once. It gets its final name only when complete, so an interrupted download is retried. */
function cachedElectron(name) {
  const want = require('electron/checksums.json')[name], file = path.join(root, 'runtime', 'electron-cache', name);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    execFileSync('curl', ['-fsSL', '-o', `${file}.part`, `https://github.com/electron/electron/releases/download/v${ELECTRON}/${name}`], { stdio: 'inherit' });
    fs.renameSync(`${file}.part`, file);
  }
  if (!want || hash(fs.readFileSync(file)) !== want) throw new Error(`${file} does not match Electron's published checksum. If the download was cut off, delete it and try again.`);
  return file;
}
const officialCache = new Map();
function official(arch) {
  if (officialCache.has(arch)) return officialCache.get(arch);
  const name = `electron-v${ELECTRON}-darwin-${arch}.zip`;
  const file = cachedElectron(name);
  const app = new Map(), top = new Map();
  for (const [k, v] of readZip(file)) {
    if (!k.startsWith('Electron.app')) { top.set(k, v); continue; }
    if (k === 'Electron.app') continue;
    const rel = k.slice('Electron.app/'.length).replace(/Electron Helper/g, `${pkg.build.productName} Helper`).replace(/^Contents\/MacOS\/Electron$/, `Contents/MacOS/${pkg.build.productName}`);
    app.set(rel, v);
  }
  officialCache.set(arch, { app, top });
  return { app, top };
}

// --- Mach-O: compare everything except the code signature; read entitlements + flags from it ---
const FUSE_SENTINEL = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX');
const FUSES = ['runAsNode', 'enableCookieEncryption', 'enableNodeOptionsEnvironmentVariable', 'enableNodeCliInspectArguments',
  'enableEmbeddedAsarIntegrityValidation', 'onlyLoadAppFromAsar', 'loadBrowserProcessSpecificV8Snapshot', 'grantFileProtocolExtraPrivileges', 'enableWasmTrapHandlers'];

function macho(buf) {
  if (!buf || buf.length < 32 || buf.readUInt32LE(0) !== 0xfeedfacf) return null; // per-arch zips hold thin 64-bit binaries only
  const r = { type: buf.readUInt32LE(12), ncmds: buf.readUInt32LE(16), sizeofcmds: buf.readUInt32LE(20), mask: [] };
  for (let i = 0, p = 32, n = buf.readUInt32LE(16); i < n; i++) {
    const cmd = buf.readUInt32LE(p), size = buf.readUInt32LE(p + 4);
    if (cmd === 0x1d) { r.csLc = p; r.csOff = buf.readUInt32LE(p + 8); r.csSize = buf.readUInt32LE(p + 12); r.mask.push([p + 12, 4]); }
    if (cmd === 0x19 && buf.toString('latin1', p + 8, p + 24).replace(/\0+$/, '') === '__LINKEDIT') r.mask.push([p + 32, 8], [p + 48, 8]);
    p += size;
  }
  return r;
}

function fuseWire(buf) {
  const at = buf.indexOf(FUSE_SENTINEL);
  if (at < 0 || buf.indexOf(FUSE_SENTINEL, at + 1) >= 0) return null;
  return { at: at + 34, len: buf[at + 33], wire: buf.toString('latin1', at + 34, at + 34 + buf[at + 33]), version: buf[at + 32] };
}

/** Electron's default fuses with the ones package.json sets. */
const expectedFuses = wire => [...wire].map((c, i) => (pkg.build.electronFuses[FUSES[i]] === undefined || c === 'r' ? c : pkg.build.electronFuses[FUSES[i]] ? '1' : '0')).join('');

// DER entitlements as codesign writes them (keys sorted), for comparison byte for byte.
function derEntitlements(obj) {
  const tlv = (tag, body) => {
    const n = body.length;
    const len = n < 128 ? Buffer.from([n]) : n < 256 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255]);
    return Buffer.concat([Buffer.from([tag]), len, body]);
  };
  const pairs = Object.keys(obj).sort().map(k => {
    if (obj[k] !== true && obj[k] !== false) throw new Error('only boolean entitlements are supported');
    return tlv(0x30, Buffer.concat([tlv(0x0c, Buffer.from(k, 'utf8')), tlv(0x01, Buffer.from([obj[k] ? 0xff : 0]))]));
  });
  return tlv(0x70, Buffer.concat([tlv(0x02, Buffer.from([1])), tlv(0xb0, Buffer.concat(pairs))]));
}

// An empty requirement set and an empty certificate blob: what an ad-hoc signature has.
const NO_REQUIREMENTS = Buffer.from('fade0c010000000c00000000', 'hex'), NO_CERTIFICATE = Buffer.from('fade0b0100000008', 'hex');
const sha = b => crypto.createHash('sha256').update(b).digest();

/**
 * The ad-hoc signature, in full: its parts and nothing else, the hardened-runtime flag, and every hash in it recomputed
 * from the file. ctx: { id: expected identifier or RegExp, info: Info.plist bytes, seal: CodeResources bytes }.
 * Returns the signature's own hash (cdhash), which the enclosing bundle's seal list refers to.
 */
function checkSignature(rel, buf, m, ents, ctx, problems) {
  const bad = why => { problems.push(`${rel}: ${why}`); return null; };
  const sb = buf.subarray(m.csOff, m.csOff + m.csSize);
  if (buf.length !== m.csOff + m.csSize || sb.length < 12 || sb.readUInt32BE(0) !== 0xfade0cc0) return bad('code signature is not where it should be');
  const isExe = m.type === 2, want = isExe ? [0, 2, 5, 7, 0x10000] : [0, 2, 0x10000];
  const n = sb.readUInt32BE(8), parts = new Map();
  if (n !== want.length) return bad('unexpected code signature parts');
  let at = 12 + n * 8;
  for (let i = 0; i < n; i++) {
    const type = sb.readUInt32BE(12 + i * 8), o = sb.readUInt32BE(16 + i * 8);
    if (type !== want[i] || o !== at || o + 8 > sb.length) return bad('unexpected code signature parts');
    const len = sb.readUInt32BE(o + 4);
    if (len < 8 || o + len > sb.length) return bad('unexpected code signature parts');
    parts.set(type, sb.subarray(o, o + len)); at = o + len;
  }
  // Bytes after it are what is left of the longer signature codesign replaced: read-only data that nothing refers to.
  if (at !== sb.readUInt32BE(4)) return bad('unexpected code signature parts');
  const cd = parts.get(0);
  const flags = cd.readUInt32BE(12), hashAt = cd.readUInt32BE(16), idAt = cd.readUInt32BE(20), nSpecial = cd.readUInt32BE(24), nCode = cd.readUInt32BE(28), limit = cd.readUInt32BE(32);
  if (cd.readUInt32BE(0) !== 0xfade0c02 || cd.readUInt32BE(8) !== 0x20500 || cd[36] !== 32 || cd[37] !== 2 || cd[38] || ![12, 14].includes(cd[39])) return bad('unexpected code signature format');
  if (flags !== 0x10002) bad(isExe ? 'executable is not signed with the hardened runtime' : 'unexpected code signature flags'); // ad-hoc + runtime, nothing else
  if (cd.readUInt32BE(40) || cd.readUInt32BE(44) || cd.readUInt32BE(48) || cd.readBigUInt64BE(56) || cd.readBigUInt64BE(80) !== (isExe ? 1n : 0n)) bad('unexpected code signature fields');
  const id = cd.toString('latin1', idAt, cd.indexOf(0, idAt));
  if (typeof ctx.id === 'string' ? id !== ctx.id : !ctx.id.test(id)) bad(`signed as ${id}`);
  const page = 2 ** cd[39];
  if (limit !== m.csOff || nCode !== Math.ceil(limit / page) || hashAt + nCode * 32 !== cd.length) return bad('code signature does not cover the file');
  for (let i = 0; i < nCode; i++) if (!sha(buf.subarray(i * page, Math.min((i + 1) * page, limit))).equals(cd.subarray(hashAt + i * 32, hashAt + i * 32 + 32))) return bad('code signature does not match the file');
  if (!parts.get(2).equals(NO_REQUIREMENTS) || !parts.get(0x10000).equals(NO_CERTIFICATE)) bad('unexpected code signature parts');
  if (isExe) {
    const x = parts.get(5), d = parts.get(7);
    const own = fs.readFileSync(path.join(root, pkg.build.mac.entitlements), 'utf8').replace(/\r\n/g, '\n');
    if (x.readUInt32BE(0) !== 0xfade7171 || x.toString('utf8', 8) !== own) bad(`entitlements differ from ${pkg.build.mac.entitlements}`);
    if (d.readUInt32BE(0) !== 0xfade7172 || !d.subarray(8).equals(derEntitlements(ents))) bad(`DER entitlements differ from ${pkg.build.mac.entitlements}`);
  }
  // Special hashes: Info.plist, requirements, seal list, then the two entitlement forms.
  const special = { 1: ctx.info, 2: parts.get(2), 3: ctx.seal, 5: parts.get(5), 7: parts.get(7) };
  for (let i = 1; i <= nSpecial; i++) {
    const got = cd.subarray(hashAt - i * 32, hashAt - i * 32 + 32), src = special[i];
    if (src ? !got.equals(sha(src)) : !got.every(b => !b)) bad('code signature does not match its bundle');
  }
  return sha(cd).subarray(0, 20);
}

function sameMachO(rel, got, want, ents, ctx, problems) {
  const a = macho(got), b = macho(want);
  if (!a?.csOff || !b || a.type !== b.type) return problems.push(`${rel}: binary differs from official Electron`);
  const g = Buffer.from(got.subarray(0, a.csOff));
  let w;
  if (b.csOff) {
    if (a.csOff !== b.csOff) return problems.push(`${rel}: binary differs from official Electron`);
    w = Buffer.from(want.subarray(0, b.csOff));
  } else {
    // Official Intel binaries are unsigned: codesign may only append one 16-byte LC_CODE_SIGNATURE and pad the file to 16 bytes.
    if (a.ncmds !== b.ncmds + 1 || a.sizeofcmds !== b.sizeofcmds + 16 || a.csLc !== 32 + b.sizeofcmds || a.csOff < want.length || a.csOff - want.length >= 16)
      return problems.push(`${rel}: binary differs from official Electron`);
    a.mask.push([16, 8], [a.csLc, 16]); b.mask.push([16, 8]);
    w = Buffer.alloc(a.csOff); want.copy(w);
  }
  for (const [o, n] of a.mask) g.fill(0, o, o + n);
  for (const [o, n] of b.mask) w.fill(0, o, o + n);
  const fg = fuseWire(g), fw = fuseWire(w);
  if (fg || fw) {
    if (!fg || !fw || fg.at !== fw.at || fg.len !== fw.len || fg.version !== fw.version) return problems.push(`${rel}: fuse block differs from official Electron`);
    const expect = expectedFuses(fw.wire);
    if (fg.wire !== expect) problems.push(`${rel}: fuses are ${fg.wire}, expected ${expect}`);
    g.fill(0, fg.at, fg.at + fg.len); w.fill(0, fw.at, fw.at + fw.len);
  }
  if (!g.equals(w)) return problems.push(`${rel}: binary differs from official Electron`);
  return checkSignature(rel, got, a, ents, ctx, problems);
}

// --- Info.plist: official values except the keys electron-builder is told to set ---
function expectedPlist(rel, off, asarHash) {
  const p = strictPlist(off);
  const helper = rel.match(/^Contents\/Frameworks\/(.+ Helper(?: \((\w+)\))?)\.app\/Contents\/Info\.plist$/);
  if (helper) return { ...p, CFBundleIdentifier: `${pkg.build.appId}.helper${helper[2] ? `.${helper[2]}` : ''}`, CFBundleDisplayName: helper[1], CFBundleExecutable: helper[1], CFBundleVersion: pkg.version };
  if (rel !== 'Contents/Info.plist') return null;
  return {
    ...p,
    CFBundleDisplayName: pkg.build.productName, CFBundleExecutable: pkg.build.productName, CFBundleName: pkg.build.productName,
    CFBundleIdentifier: pkg.build.appId, CFBundleShortVersionString: pkg.version, CFBundleVersion: pkg.version,
    ElectronAsarIntegrity: { 'Resources/app.asar': { algorithm: 'SHA256', hash: asarHash } },
    LSApplicationCategoryType: pkg.build.mac.category, LSMinimumSystemVersion: pkg.build.mac.minimumSystemVersion,
    NSHumanReadableCopyright: pkg.build.copyright,
    // electron-builder's own App Transport Security block (lets the page reach 127.0.0.1); fixed text, no code.
    NSAppTransportSecurity: { NSAllowsArbitraryLoads: true, NSAllowsLocalNetworking: true, NSExceptionDomains: Object.fromEntries(['127.0.0.1', 'localhost'].map(h => [h,
      { NSIncludesSubdomains: false, NSTemporaryExceptionAllowsInsecureHTTPLoads: true, NSTemporaryExceptionAllowsInsecureHTTPSLoads: false, NSTemporaryExceptionMinimumTLSVersion: '1.0', NSTemporaryExceptionRequiresForwardSecrecy: false }])) },
  };
}
const canon = v => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) && !Buffer.isBuffer(x) ? Object.fromEntries(Object.keys(x).sort().map(y => [y, x[y]])) : x));

// --- app.asar: every file is this checkout ---
const TEXT = /\.(js|cjs|mjs|json|html|css|md|txt|map|ts|yml|svg)$/i;
const ASAR_BLOCK = 4 * 1024 * 1024;

/**
 * The archive's own index, walked entry by entry: each one is exactly a folder or a file, read at its own offset. No path
 * lookups (@electron/asar's follow links and ".."), so nothing can be shown here as one file and run as another.
 */
function readAsar(buf, problems) {
  const bad = why => problems.push(`app.asar: ${why}`), files = new Map();
  const size = buf.readUInt32LE(4), len = buf.readUInt32LE(12), base = 8 + size, text = buf.toString('utf8', 16, 16 + len);
  if (buf.readUInt32LE(0) !== 4 || buf.readUInt32LE(8) !== size - 4 || size !== 8 + Math.ceil(len / 4) * 4 || base > buf.length) throw new Error('unexpected header');
  const index = JSON.parse(text);
  if (JSON.stringify(index) !== text) throw new Error('unusual index (such as a name listed twice)');
  let end = 0;
  (function walk(node, dir) {
    for (const [name, n] of Object.entries(node.files)) {
      const rel = dir + name;
      if (!name || name === '.' || name === '..' || /[\\/\0]/.test(name)) { bad(`unsafe name ${JSON.stringify(rel)}`); continue; }
      const keys = n && typeof n === 'object' ? Object.keys(n).filter(k => k !== 'executable').sort().join() : '';
      if (keys === 'files' && !('executable' in n) && n.files && typeof n.files === 'object') { walk(n, `${rel}/`); continue; }
      if (keys !== 'integrity,offset,size') { bad(`${rel} is not a plain file or folder`); continue; }
      const at = Number(n.offset);
      if (String(at) !== n.offset || !Number.isSafeInteger(n.size) || at !== end || base + at + n.size > buf.length) { bad(`${rel} is not where it should be`); continue; }
      const data = buf.subarray(base + at, base + at + n.size), blocks = [];
      end = at + n.size;
      for (let i = 0; i === 0 || i < data.length; i += ASAR_BLOCK) blocks.push(hash(data.subarray(i, i + ASAR_BLOCK)));
      if (canon(n.integrity) !== canon({ algorithm: 'SHA256', hash: hash(data), blockSize: ASAR_BLOCK, blocks })) bad(`${rel} has the wrong hash in the index`);
      files.set(rel, data);
    }
  })(Object.keys(index).join() === 'files' ? index : { files: {} }, '');
  if (base + end !== buf.length) bad('data that belongs to no file');
  return { files, headerHash: hash(text) };
}

/** What must be in app.asar: the app's files in git, plus the runtime dependencies as installed (type and doc files are left out by the packager). */
function expectedAsar() {
  const must = new Set(['package.json', 'LICENSE']), may = new Set();
  for (const f of execFileSync('git', ['ls-files', '-z', 'src'], { cwd: root, encoding: 'utf8' }).split('\0')) if (f) must.add(f);
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')).packages;
  for (const [dir, p] of Object.entries(lock)) {
    if (!dir || p.dev) continue;
    if (!fs.existsSync(path.join(root, dir))) { if (p.optional) continue; throw new Error(`${dir} is not installed: run npm ci`); }
    (function walk(d) {
      for (const e of fs.readdirSync(path.join(root, d), { withFileTypes: true })) {
        const f = `${d}/${e.name}`;
        if (e.isDirectory()) { if (e.name !== 'node_modules') walk(f); } else (/\.(js|cjs|mjs)$|\/package\.json$/.test(f) ? must : may).add(f);
      }
    })(dir);
  }
  return { must, may };
}

function verifyAsar(buf, problems) {
  let read;
  try { read = readAsar(buf, problems); } catch (err) { problems.push(`app.asar: ${err.message}`); return null; }
  const { must, may } = expectedAsar();
  for (const rel of must) if (!read.files.has(rel)) problems.push(`app.asar: ${rel} is missing`);
  for (const [rel, got] of read.files) {
    const local = path.join(root, rel);
    if (!(must.has(rel) || may.has(rel)) || !fs.existsSync(local)) { problems.push(`app.asar: ${rel} is not in this checkout`); continue; }
    const want = fs.readFileSync(local);
    // electron-builder drops a few build-only fields from every package.json; everything that is there must be the same
    // (Electron reads more than the obvious ones, such as v8Flags and productName).
    if (path.basename(rel) === 'package.json') {
      let g = null;
      try { g = JSON.parse(got); } catch { /* reported below */ }
      const w = JSON.parse(want);
      for (const k of ['scripts', 'devDependencies', 'build', 'keywords']) if (!(k in (g ?? {}))) delete w[k];
      if (canon(g) !== canon(w)) problems.push(`app.asar: ${rel} differs from this checkout`);
      continue;
    }
    // Windows git may check text out with CRLF; the Mac runner has LF. Line endings alone don't count, in text files only.
    const lf = b => Buffer.from(b.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
    if (!got.equals(want) && !(TEXT.test(rel) && lf(got).equals(lf(want)))) problems.push(`app.asar: ${rel} differs from this checkout`);
  }
  return read.headerHash;
}

/**
 * A bundle's seal list (CodeResources): the standard rules, and every listed file with the hash it really has.
 * cdhashes: nested code already checked, by path.
 */
const SEAL_RULES = '0b0980d44147fc655bbcce3005d2c604'; // md5 of codesign's standard rules + rules2, only to tell them from any others
function checkSeal(rel, base, files, cdhashes, problems) {
  const bad = why => problems.push(`${rel}: ${why}`);
  let p;
  try { p = strictPlist(files.get(rel).data); } catch (err) { return bad(err.message); }
  if (Object.keys(p).sort().join() !== 'files,files2,rules,rules2') return bad('unexpected seal list');
  if (crypto.createHash('md5').update(JSON.stringify([p.rules, p.rules2])).digest('hex') !== SEAL_RULES) bad('non-standard seal rules');
  const value = v => (Buffer.isBuffer(v) ? { hash: v } : v);
  for (const [k, raw] of Object.entries(p.files)) {
    const v = value(raw), f = files.get(base + k);
    if (Object.keys(v).some(x => !['hash', 'optional'].includes(x)) || !f?.data || !crypto.createHash('sha1').update(f.data).digest().equals(Buffer.from(v.hash))) bad(`wrong entry for ${k}`);
  }
  for (const [k, v] of Object.entries(p.files2)) {
    const f = files.get(base + k), keys = Object.keys(v).filter(x => x !== 'optional').sort().join();
    const ok = keys === 'hash2' ? f?.data && sha(f.data).equals(Buffer.from(v.hash2))
      : keys === 'symlink' ? f?.link === v.symlink
      : keys === 'cdhash,requirement' ? cdhashes.get(base + k)?.equals(Buffer.from(v.cdhash)) && v.requirement === `cdhash H"${Buffer.from(v.cdhash).toString('hex')}"`
      : false;
    if (!ok) bad(`wrong entry for ${k}`);
  }
}

const APP_UPDATE_YML = 'owner: Gooby0414\nrepo: beam-miner\nprovider: github\nupdaterCacheDirName: beam-miner-updater\n';

/** The code bundles in the app: where each keeps its executable, Info.plist and seal list. */
function bundlesIn(off) {
  const out = [{ dir: '', base: 'Contents/', exe: `Contents/MacOS/${pkg.build.productName}`, info: 'Contents/Info.plist', seal: 'Contents/_CodeSignature/CodeResources' }];
  for (const rel of off.keys()) {
    const app = rel.match(/^Contents\/Frameworks\/([^/]+)\.app$/), fw = rel.match(/^Contents\/Frameworks\/([^/]+)\.framework$/);
    if (app) out.push({ dir: rel, base: `${rel}/Contents/`, exe: `${rel}/Contents/MacOS/${app[1]}`, info: `${rel}/Contents/Info.plist`, seal: `${rel}/Contents/_CodeSignature/CodeResources` });
    if (fw) out.push({ dir: rel, base: `${rel}/Versions/A/`, exe: `${rel}/Versions/A/${fw[1]}`, info: `${rel}/Versions/A/Resources/Info.plist`, seal: `${rel}/Versions/A/_CodeSignature/CodeResources` });
  }
  return out;
}

function verifyApp(label, files, arch) {
  const problems = [];
  const { app: off, top } = official(arch);
  const ents = require('plist').parse(fs.readFileSync(path.join(root, pkg.build.mac.entitlements), 'utf8')); // our own file
  const asarFile = files.get('Contents/Resources/app.asar');
  const asarHash = asarFile?.data ? verifyAsar(asarFile.data, problems) : (problems.push('no app.asar'), null);
  // Files electron-builder adds, and what each must be.
  const extra = {
    'Contents/Resources/app.asar': v => Boolean(v.data),
    'Contents/Resources/app-update.yml': v => v.data?.toString('utf8') === APP_UPDATE_YML,
    'Contents/Resources/LICENSE.electron.txt': v => Boolean(v.data?.equals(top.get('LICENSE').data)),
    'Contents/Resources/LICENSES.chromium.html': v => Boolean(v.data?.equals(top.get('LICENSES.chromium.html').data)),
  };
  // Seal lists exist only in real bundles: the app, its helpers and its frameworks.
  const bundles = bundlesIn(off), seals = new Map(bundles.filter(b => b.seal).map(b => [b.seal, b]));
  const cdhashes = new Map(), inner = (a, b) => b.split('/').length - a.split('/').length; // deepest first: a bundle's list names the code inside it
  for (const [rel, v] of files) {
    const o = off.get(rel);
    if (extra[rel]) { if (!extra[rel](v) || v.exec) problems.push(`${rel}: unexpected content`); continue; }
    if (seals.has(rel)) { if (!v.data || v.exec) problems.push(`${rel}: unexpected`); continue; } // contents checked below
    if (seals.has(`${rel}/CodeResources`)) { if (!v.dir) problems.push(`${rel}: unexpected`); continue; }
    if (!o) { problems.push(`${rel}: not part of Electron or BEAM Miner`); continue; }
    if (v.dir || o.dir) { if (!v.dir || !o.dir) problems.push(`${rel}: file/folder mismatch`); continue; }
    if (v.link || o.link) { if (v.link !== o.link) problems.push(`${rel}: symlink differs`); continue; }
    if (v.exec !== o.exec) problems.push(`${rel}: executable bit differs`);
    const pl = rel.endsWith('Info.plist') && expectedPlist(rel, o.data, asarHash);
    if (pl) {
      let got = null;
      try { got = strictPlist(v.data); } catch (err) { problems.push(`${rel}: ${err.message}`); continue; }
      if (canon(got) !== canon(pl)) problems.push(`${rel}: Info.plist differs from what the build should write`);
      continue;
    }
    if (macho(o.data) || macho(v.data)) {
      const b = bundles.find(x => x.exe === rel), info = b && files.get(b.info)?.data;
      let id = new RegExp(`^${path.posix.basename(rel, '.dylib').replace(/[^\w]/g, '\\$&')}(-[0-9a-f]{40})?$`); // loose binaries: name plus their build id
      if (info) try { id = strictPlist(info).CFBundleIdentifier; } catch { /* reported with the Info.plist */ }
      const cd = sameMachO(rel, v.data, o.data, ents, { id, info, seal: b?.seal && files.get(b.seal)?.data }, problems);
      if (Buffer.isBuffer(cd)) { cdhashes.set(rel, cd); if (b) cdhashes.set(b.dir, cd); }
      continue;
    }
    if (!v.data.equals(o.data)) problems.push(`${rel}: differs from official Electron`);
  }
  for (const b of [...bundles].sort((x, y) => inner(x.dir, y.dir))) {
    if (!files.get(b.seal)?.data) { problems.push(`${b.seal}: missing`); continue; }
    checkSeal(b.seal, b.base, files, cdhashes, problems);
  }
  for (const rel of off.keys()) if (!files.has(rel) && rel !== 'Contents/Resources/default_app.asar') problems.push(`${rel}: missing`);
  return problems.map(p => `${label}: ${p}`);
}

function appOf(entries) {
  const files = new Map(), rest = new Map();
  for (const [k, v] of entries) {
    if (k === APP && v.dir) continue; // the folder itself; a link or file with that name is reported
    if (k.startsWith(`${APP}/`)) files.set(k.slice(APP.length + 1), v); else rest.set(k, v);
  }
  return { files, rest };
}

function verifyZip(zip, arch) {
  const label = path.basename(zip);
  try {
    const { files, rest } = appOf(readZip(zip, { canonical: true }));
    const bad = [...rest.keys()].map(k => `${label}: ${k} is outside the app`);
    return { bad: bad.concat(verifyApp(label, files, arch)), files };
  } catch (err) { return { bad: [`${label}: ${err.message}`], files: null }; }
}

function verifyDmg(dmg, zipFiles, entries) {
  const label = path.basename(dmg);
  try {
    const { files, rest } = appOf(entries || readDmg(dmg));
    const bad = [];
    // Volume root: the app, the Applications shortcut, electron-builder's own background, Finder's layout file and HFS+'s
    // two empty system folders. Nothing else, and nothing runnable.
    const background = path.join(root, 'node_modules', 'dmg-builder', 'templates', 'background.tiff');
    for (const [k, v] of rest) {
      const ok = k === 'Applications' ? v.link === '/Applications'
        : k === '.HFS+ Private Directory Data\r' || k === '\0\0\0\0HFS+ Private Data' ? v.dir
        : k === '.background.tiff' ? v.data?.equals(fs.readFileSync(background)) && !v.exec
        : k === '.DS_Store' ? v.data && !v.exec && v.data.length <= 32768 && v.data.toString('latin1', 0, 8) === '\0\0\0\x01Bud1' // icon positions; its bytes change with every build
        : false;
      if (!ok) bad.push(`${JSON.stringify(k)}: unexpected on the disk image`);
    }
    if (!zipFiles) bad.push('the zip did not verify, so the dmg cannot be compared');
    else {
      for (const [k, v] of zipFiles) {
        const d = files.get(k);
        const same = d && (d.mode === undefined || d.mode === (v.dir || v.link || v.exec ? 0o755 : 0o644)) && (v.dir ? d.dir : v.link ? d.link === v.link : d.data && d.data.equals(v.data) && d.exec === v.exec);
        if (!same) bad.push(`${k}: differs from the verified zip`);
      }
      for (const k of files.keys()) if (!zipFiles.has(k)) bad.push(`${k}: not in the verified zip`);
    }
    return bad.map(b => `${label}: ${b}`);
  } catch (err) { return [`${label}: ${err.message}`]; }
}

// Every zip and dmg in the folder must verify; a missing dmg is fine (only the zips are required).
function verifyFolder(dir) {
  const bad = [];
  for (const arch of ['arm64', 'x64']) {
    const zip = path.join(dir, `BEAM-Miner-${pkg.version}-mac-${arch}.zip`), dmg = path.join(dir, `BEAM-Miner-mac-${arch}.dmg`);
    if (!fs.existsSync(zip)) { bad.push(`missing ${path.basename(zip)}`); continue; }
    const z = verifyZip(zip, arch);
    bad.push(...z.bad);
    if (fs.existsSync(dmg)) bad.push(...verifyDmg(dmg, z.bad.length ? null : z.files));
  }
  const known = new Set(['arm64', 'x64'].flatMap(a => [`BEAM-Miner-${pkg.version}-mac-${a}.zip`, `BEAM-Miner-mac-${a}.dmg`]));
  for (const f of fs.readdirSync(dir)) if (/\.(zip|dmg)$/i.test(f) && !known.has(f)) bad.push(`${f}: unexpected build file`);
  return bad;
}

if (require.main === module) {
  const dir = process.argv[2];
  const bad = verifyFolder(dir);
  if (bad.length) { console.error(`The Mac build does not match official Electron + this checkout:\n  ${bad.slice(0, 40).join('\n  ')}${bad.length > 40 ? `\n  …and ${bad.length - 40} more` : ''}`); process.exit(1); }
  console.log(`Mac build verified (official Electron ${ELECTRON} files, fuses, entitlements, Info.plist, app code, dmgs): ${fs.readdirSync(dir).filter(f => /\.(zip|dmg)$/.test(f)).join(', ')}`);
}
module.exports = { verifyFolder, verifyZip, verifyDmg, verifyApp, appOf, verifyAsar, expectedAsar, cachedElectron, fuseWire, expectedFuses, APP_UPDATE_YML };
