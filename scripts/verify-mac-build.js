// SPDX-License-Identifier: GPL-3.0-or-later
// Before the release key signs a Mac build made on GitHub's runner, check ALL of it, so a tampered runner can't get a
// signature:
//   - every file outside app.asar is the official Electron release (hash-pinned zip), byte for byte; Mach-O binaries may
//     differ only in their ad-hoc code signature and, in Electron Framework, the fuse bytes we set;
//   - fuses, entitlements and the hardened-runtime flag are exactly what package.json asks for;
//   - Info.plist is Electron's with only our name/id/version/asar-hash changes, and the asar hash matches the asar;
//   - every file in app.asar is this checkout, and nothing else is in the bundle;
//   - each dmg holds exactly the verified zip's app, plus the Applications link and Finder layout files.
// Usage: node scripts/verify-mac-build.js <folder with the mac zips and dmgs>   (exits 1 on any difference)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const asar = require('@electron/asar');
const plist = require('plist');
const { readZip } = require('./lib/zipread');
const { readDmg } = require('./lib/dmgread');

const root = path.join(__dirname, '..');
const pkg = require('../package.json');
const ELECTRON = require('electron/package.json').version;
const APP = `${pkg.build.productName}.app`;
const hash = b => crypto.createHash('sha256').update(b).digest('hex');

// --- official Electron, pinned by the checksums shipped in the electron package (from package-lock) ---
const officialCache = new Map();
function official(arch) {
  if (officialCache.has(arch)) return officialCache.get(arch);
  const name = `electron-v${ELECTRON}-darwin-${arch}.zip`;
  const want = require('electron/checksums.json')[name];
  const file = path.join(root, 'runtime', 'electron-cache', name);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    execFileSync('curl', ['-fsSL', '-o', file, `https://github.com/electron/electron/releases/download/v${ELECTRON}/${name}`], { stdio: 'inherit' });
  }
  if (!want || hash(fs.readFileSync(file)) !== want) throw new Error(`${name} does not match Electron's published checksum`);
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

function checkSignature(rel, buf, m, ents, problems) {
  const sb = buf.subarray(m.csOff, m.csOff + m.csSize);
  if (buf.length !== m.csOff + m.csSize || sb.length < 12 || sb.readUInt32BE(0) !== 0xfade0cc0) return problems.push(`${rel}: code signature is not where it should be`);
  let runtime = false;
  for (let i = 0, n = sb.readUInt32BE(8); i < n; i++) {
    const type = sb.readUInt32BE(12 + i * 8), o = sb.readUInt32BE(16 + i * 8), blob = sb.subarray(o, o + sb.readUInt32BE(o + 4));
    if (type === 0 || (type >= 0x1000 && type <= 0x1004)) runtime = runtime || Boolean(blob.readUInt32BE(12) & 0x10000);
    else if (type === 5) { if (JSON.stringify(plist.parse(blob.subarray(8).toString('utf8'))) !== JSON.stringify(ents)) problems.push(`${rel}: entitlements differ from ${pkg.build.mac.entitlements}`); }
    else if (type === 7) { if (!blob.subarray(8).equals(derEntitlements(ents))) problems.push(`${rel}: DER entitlements differ from ${pkg.build.mac.entitlements}`); }
    else if (type !== 2 && type !== 0x10000) problems.push(`${rel}: unexpected code signature part ${type.toString(16)}`);
  }
  if (m.type === 2 && !runtime) problems.push(`${rel}: executable is not signed with the hardened runtime`);
}

function sameMachO(rel, got, want, ents, problems) {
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
    const expect = [...fw.wire].map((c, i) => (pkg.build.electronFuses[FUSES[i]] === undefined || c === 'r' ? c : pkg.build.electronFuses[FUSES[i]] ? '1' : '0')).join('');
    if (fg.wire !== expect) problems.push(`${rel}: fuses are ${fg.wire}, expected ${expect}`);
    g.fill(0, fg.at, fg.at + fg.len); w.fill(0, fw.at, fw.at + fw.len);
  }
  if (!g.equals(w)) return problems.push(`${rel}: binary differs from official Electron`);
  checkSignature(rel, got, a, ents, problems);
}

// --- Info.plist: official values except the keys electron-builder is told to set ---
function expectedPlist(rel, off, asarHash) {
  const p = plist.parse(off.toString('utf8'));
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
function verifyAsar(buf, problems) {
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'beam-verify-')), 'app.asar');
  fs.writeFileSync(tmp, buf);
  try {
    for (const name of asar.listPackage(tmp, { isPack: false })) {
      const rel = name.replace(/^[\\/]/, '');
      const st = asar.statFile(tmp, rel);
      if (st.files) continue;
      if (st.link || st.unpacked) { problems.push(`app.asar: ${rel} is a ${st.link ? 'symlink' : 'unpacked file'}`); continue; }
      const local = path.join(root, rel);
      if (!fs.existsSync(local)) { problems.push(`app.asar: ${rel} is not in this checkout`); continue; }
      const got = asar.extractFile(tmp, rel), want = fs.readFileSync(local);
      // electron-builder rewrites every package.json (drops build/dev fields): compare only what runs.
      if (path.basename(rel) === 'package.json') {
        const pick = j => JSON.stringify({ name: j.name, version: j.version, main: j.main, exports: j.exports ?? null, type: j.type ?? null, dependencies: j.dependencies ?? {} });
        if (pick(JSON.parse(got)) !== pick(JSON.parse(want))) problems.push(`app.asar: ${rel} name/version/main/dependencies differ`);
        continue;
      }
      // Windows git may check text out with CRLF; the Mac runner has LF. Line endings alone don't count, in text files only.
      const lf = b => Buffer.from(b.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
      if (!got.equals(want) && !(TEXT.test(rel) && lf(got).equals(lf(want)))) problems.push(`app.asar: ${rel} differs from this checkout`);
    }
    return hash(asar.getRawHeader(tmp).headerString);
  } finally {
    fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
  }
}

const APP_UPDATE_YML = 'owner: Gooby0414\nrepo: beam-miner\nprovider: github\nupdaterCacheDirName: beam-miner-updater\n';

function verifyApp(label, files, arch) {
  const problems = [];
  const { app: off, top } = official(arch);
  const ents = plist.parse(fs.readFileSync(path.join(root, pkg.build.mac.entitlements), 'utf8'));
  const asarFile = files.get('Contents/Resources/app.asar');
  const asarHash = asarFile?.data ? verifyAsar(asarFile.data, problems) : (problems.push('no app.asar'), null);
  // Files electron-builder adds, and what each must be.
  const extra = {
    'Contents/Resources/app.asar': v => Boolean(v.data),
    'Contents/Resources/app-update.yml': v => v.data?.toString('utf8') === APP_UPDATE_YML,
    'Contents/Resources/LICENSE.electron.txt': v => Boolean(v.data?.equals(top.get('LICENSE').data)),
    'Contents/Resources/LICENSES.chromium.html': v => Boolean(v.data?.equals(top.get('LICENSES.chromium.html').data)),
  };
  for (const [rel, v] of files) {
    const o = off.get(rel);
    if (extra[rel]) { if (!extra[rel](v) || v.exec) problems.push(`${rel}: unexpected content`); continue; }
    if (/(^|\/)_CodeSignature$/.test(rel)) { if (!v.dir) problems.push(`${rel}: unexpected`); continue; }
    if (/(^|\/)_CodeSignature\/CodeResources$/.test(rel)) { if (!v.data || v.exec || macho(v.data)) problems.push(`${rel}: unexpected`); continue; } // seal list: data, no code
    if (!o) { problems.push(`${rel}: not part of Electron or BEAM Miner`); continue; }
    if (v.dir || o.dir) { if (!v.dir || !o.dir) problems.push(`${rel}: file/folder mismatch`); continue; }
    if (v.link || o.link) { if (v.link !== o.link) problems.push(`${rel}: symlink differs`); continue; }
    if (v.exec !== o.exec) problems.push(`${rel}: executable bit differs`);
    const pl = rel.endsWith('Info.plist') && expectedPlist(rel, o.data, asarHash);
    if (pl) { if (canon(plist.parse(v.data.toString('utf8'))) !== canon(pl)) problems.push(`${rel}: Info.plist differs from what the build should write`); continue; }
    if (macho(o.data) || macho(v.data)) { sameMachO(rel, v.data, o.data, ents, problems); continue; }
    if (!v.data.equals(o.data)) problems.push(`${rel}: differs from official Electron`);
  }
  for (const rel of off.keys()) if (!files.has(rel) && rel !== 'Contents/Resources/default_app.asar') problems.push(`${rel}: missing`);
  return problems.map(p => `${label}: ${p}`);
}

function appOf(entries) {
  const files = new Map(), rest = new Map();
  for (const [k, v] of entries) {
    if (k === APP) continue;
    if (k.startsWith(`${APP}/`)) files.set(k.slice(APP.length + 1), v); else rest.set(k, v);
  }
  return { files, rest };
}

function verifyZip(zip, arch) {
  const label = path.basename(zip);
  try {
    const { files, rest } = appOf(readZip(zip));
    const bad = [...rest.keys()].map(k => `${label}: ${k} is outside the app`);
    return { bad: bad.concat(verifyApp(label, files, arch)), files };
  } catch (err) { return { bad: [`${label}: ${err.message}`], files: null }; }
}

function verifyDmg(dmg, zipFiles, entries) {
  const label = path.basename(dmg);
  try {
    const { files, rest } = appOf(entries || readDmg(dmg));
    const bad = [];
    // Volume root: the app, the Applications shortcut, Finder layout data and HFS+'s own empty folders. Nothing runnable.
    for (const [k, v] of rest) {
      if (k === 'Applications') { if (v.link !== '/Applications') bad.push(`${k}: not a link to /Applications`); continue; }
      if (/^(\.HFS\+ Private Directory Data\r|\0\0\0\0HFS\+ Private Data|\.fseventsd|\.Trashes|\.background)$/.test(k)) { if (!v.dir) bad.push(`${JSON.stringify(k)}: unexpected`); continue; }
      if (/^(\.DS_Store|\.background\.tiff|\.background\/[\w.-]+|\.VolumeIcon\.icns|\.journal|\.journal_info_block)$/.test(k) && v.data && !v.exec && !macho(v.data)) continue;
      bad.push(`${JSON.stringify(k)}: unexpected file on the disk image`);
    }
    if (!zipFiles) bad.push('the zip did not verify, so the dmg cannot be compared');
    else {
      for (const [k, v] of zipFiles) {
        const d = files.get(k);
        const same = d && (v.dir ? d.dir : v.link ? d.link === v.link : d.data && d.data.equals(v.data) && d.exec === v.exec);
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
module.exports = { verifyFolder, verifyZip, verifyDmg, verifyApp, appOf };
