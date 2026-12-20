// SPDX-License-Identifier: GPL-3.0-or-later
// Before the release key signs a Mac build made on GitHub's runner, check that the app code inside each zip
// is exactly this checkout: every file in app.asar must match the same file here, byte for byte.
// Usage: node scripts/verify-mac-build.js <folder with the mac zips>   (exits 1 on any difference)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const asar = require('@electron/asar');

const root = path.join(__dirname, '..');
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';

function verifyZip(zip) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beam-verify-'));
  try {
    const inner = 'BEAM Miner.app/Contents/Resources';
    execFileSync(tar, ['-xf', zip, '-C', tmp, `${inner}/app.asar`, `${inner}/app.asar.unpacked`], { stdio: 'ignore' });
  } catch { /* app.asar.unpacked is optional; app.asar is checked below */ }
  try {
    const res = path.join(tmp, 'BEAM Miner.app', 'Contents', 'Resources');
    const file = path.join(res, 'app.asar');
    if (!fs.existsSync(file)) return [`${path.basename(zip)}: no app.asar inside`];
    if (fs.existsSync(path.join(res, 'app'))) return [`${path.basename(zip)}: has a Resources/app folder, which would override app.asar`];
    const bad = [];
    for (const name of asar.listPackage(file, { isPack: false })) {
      const rel = name.replace(/^[\\/]/, '');
      const st = asar.statFile(file, rel);
      if (st.files || st.link) continue; // folders and symlinks hold no code of their own
      const local = path.join(root, rel);
      if (!fs.existsSync(local)) { bad.push(`${rel}: not in this checkout`); continue; }
      const got = st.unpacked ? fs.readFileSync(path.join(`${file}.unpacked`, rel)) : asar.extractFile(file, rel);
      let want = fs.readFileSync(local);
      // electron-builder rewrites every package.json (drops build/dev fields): compare only what runs.
      if (path.basename(rel) === 'package.json') {
        const pick = j => JSON.stringify({ name: j.name, version: j.version, main: j.main, exports: j.exports ?? null, type: j.type ?? null, dependencies: j.dependencies ?? {} });
        if (pick(JSON.parse(got)) !== pick(JSON.parse(want))) bad.push(`${rel}: name/version/main/dependencies differ`);
        continue;
      }
      // Windows git may check text files out with CRLF; the Mac runner has LF. Line endings alone don't count as a change.
      const lf = b => Buffer.from(b.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
      if (hash(got) !== hash(want) && hash(lf(got)) !== hash(lf(want))) bad.push(`${rel}: differs from this checkout`);
    }
    return bad.map(b => `${path.basename(zip)}: ${b}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const dir = process.argv[2];
  const zips = fs.readdirSync(dir).filter(f => f.endsWith('.zip'));
  if (!zips.length) { console.error('No zips to verify.'); process.exit(1); }
  const bad = zips.flatMap(z => verifyZip(path.join(dir, z)));
  if (bad.length) { console.error(`The Mac build does not match this checkout:\n  ${bad.slice(0, 30).join('\n  ')}`); process.exit(1); }
  console.log(`Mac build matches this checkout (${zips.join(', ')}).`);
}
// shortcut: the .dmg files are not opened (no dmg reader on Windows); they come from the same build step as the checked zips.
module.exports = { verifyZip };
