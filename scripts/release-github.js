// SPDX-License-Identifier: GPL-3.0-or-later
// npm run release:github — after `npm run ship` (Windows, dist/) and `npm run ship:mac` (macOS, dist-mac/):
// publishes ONE GitHub release vX.Y.Z, marked latest, with both platforms and one signed SHA256SUMS.txt.
// Stable names the website links to (releases/latest/download/<name>): BEAM-Miner-Setup.exe,
// BEAM-Miner-mac-arm64.dmg, BEAM-Miner-mac-x64.dmg, install.sh. Installed apps update from this release.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const version = require('../package.json').version;
const tag = `v${version}`;
const out = path.join(root, 'dist-release');
const gh = (...a) => execFileSync('gh', a, { cwd: root, encoding: 'utf8' });

// Both platforms are checked against this checkout, so it has to be exactly what's public.
const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
if (git('status', '--porcelain', '--untracked-files=no')) throw new Error('Commit your changes first: the release is verified against this checkout.');
const stray = git('status', '--porcelain', '--untracked-files=all', '--ignored', '--', 'src');
if (stray) throw new Error(`Files under src/ that aren't in git would be packed into the app:\n${stray}`);
git('fetch', '-q', 'origin', 'main');
if (git('rev-parse', 'HEAD') !== git('rev-parse', 'origin/main')) throw new Error('Push your commits first.');

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out);
const take = (dir, name) => {
  const from = path.join(root, dir, name);
  if (!fs.existsSync(from)) throw new Error(`Missing ${dir}/${name}: run npm run ship and npm run ship:mac for ${version} first.`);
  fs.copyFileSync(from, path.join(out, name));
};
for (const k of ['setup', 'portable']) take('dist', `BEAM-Miner-${version}-${k}.exe`);
for (const a of ['arm64', 'x64']) { take('dist-mac', `BEAM-Miner-${version}-mac-${a}.zip`); take('dist-mac', `BEAM-Miner-mac-${a}.dmg`); }
take('dist-mac', 'install.sh');
fs.copyFileSync(path.join(out, `BEAM-Miner-${version}-setup.exe`), path.join(out, 'BEAM-Miner-Setup.exe')); // the website's one-click link

// Check the Mac files again right before they're signed: dist-mac sat on disk since ship:mac.
const problems = require('./verify-mac-build').verifyFolder(out);
if (fs.readFileSync(path.join(out, 'install.sh'), 'utf8') !== fs.readFileSync(path.join(root, 'scripts', 'install-mac.sh'), 'utf8').replace(/\r\n/g, '\n')) problems.push('install.sh differs from scripts/install-mac.sh');
if (problems?.length) throw new Error(`Mac build check failed:\n${problems.join('\n')}`);
execFileSync(process.execPath, [path.join(root, 'scripts', 'release.js'), out], { stdio: 'inherit' });
if (!fs.existsSync(path.join(out, 'SHA256SUMS.txt.sig'))) throw new Error('Not signed: installed apps would refuse this update.');

const notes = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8').split(/^## /m).find(s => s.startsWith(version))?.replace(/^.*\n/, '').trim() ?? '';
gh('release', 'create', tag, '--draft', '--target', 'main', '--title', `BEAM Miner ${version}`, '--notes', `${notes}

**Windows:** download BEAM-Miner-Setup.exe.
**Mac:** open Terminal and paste \`curl -fsSL https://github.com/Gooby0414/beam-miner/releases/latest/download/install.sh | bash\`, or download the .dmg (Apple Silicon = arm64, Intel = x64).
Installed copies update themselves. Verify with SHA256SUMS.txt (Ed25519-signed: SHA256SUMS.txt.sig).`);
// Upload one file at a time with retries: GitHub times out on big batches.
for (const f of fs.readdirSync(out)) {
  for (let i = 1; ; i++) {
    try { gh('release', 'upload', tag, path.join(out, f), '--clobber'); console.log(`uploaded ${f}`); break; }
    catch (err) { if (i === 3) throw err; console.log(`retrying ${f}`); }
  }
}
gh('release', 'edit', tag, '--draft=false', '--latest');
console.log(`\nPublished ${tag} (latest) for Windows and macOS.`);
