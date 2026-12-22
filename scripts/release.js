// SPDX-License-Identifier: GPL-3.0-or-later
// Writes dist/SHA256SUMS.txt for the release files and, if the BEAM release key is present,
// signs it to dist/SHA256SUMS.txt.sig (Ed25519, base64). The app refuses updates without a valid signature.
// Key location: BEAM_SIGNING_KEY env var, else ~/.beam-miner/release-signing-key.pem (never in the repo).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { verifySignature } = require('../src/main/updater');

const dist = process.argv[2] ? path.resolve(process.argv[2]) : path.join(__dirname, '..', 'dist'); // ship-mac passes dist-mac
const files = fs.readdirSync(dist).filter(f => /\.(exe|json|zip|dmg|sh)$/.test(f) && !f.endsWith('__uninstaller.exe'));
// Never sign a Windows build that isn't official Electron plus this source (Mac builds are checked by their own scripts).
if (files.some(f => f.endsWith('.exe'))) {
  const bad = require('./verify-win-build').verifyWinFolder(dist);
  if (bad.length) throw new Error(`Windows build check failed:\n${bad.slice(0, 40).join('\n')}`);
  console.log('Windows build verified: official Electron files and this source.');
}
// The signed version line ties these checksums to one release: an old signed list can't be replayed under a newer tag.
const sums = `# version ${require('../package.json').version}\n${files.map(f => `${crypto.createHash('sha256').update(fs.readFileSync(path.join(dist, f))).digest('hex')}  ${f}`).join('\n')}\n`;
fs.writeFileSync(path.join(dist, 'SHA256SUMS.txt'), sums);
console.log(sums);

const keyFile = process.env.BEAM_SIGNING_KEY || path.join(os.homedir(), '.beam-miner', 'release-signing-key.pem');
if (!fs.existsSync(keyFile)) {
  console.warn(`No signing key at ${keyFile}: SHA256SUMS.txt is NOT signed. Installed apps will not accept this as an update.`);
  process.exit(0);
}
const sig = crypto.sign(null, Buffer.from(sums), fs.readFileSync(keyFile)).toString('base64');
if (!verifySignature(sums, sig)) throw new Error('Signing key does not match the public key built into the app.');
fs.writeFileSync(path.join(dist, 'SHA256SUMS.txt.sig'), `${sig}\n`);
console.log('Signed: SHA256SUMS.txt.sig (verified against the built-in public key)');
