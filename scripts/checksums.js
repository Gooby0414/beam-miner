// SPDX-License-Identifier: GPL-3.0-or-later
// Writes dist/SHA256SUMS.txt for every release artifact (sha256sum-compatible format).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const dist = path.join(__dirname, '..', 'dist');
const files = fs.readdirSync(dist).filter(f => /\.(exe|json)$/.test(f) && !f.startsWith('builder-'));
const lines = files.map(f => `${crypto.createHash('sha256').update(fs.readFileSync(path.join(dist, f))).digest('hex')}  ${f}`);
fs.writeFileSync(path.join(dist, 'SHA256SUMS.txt'), `${lines.join('\n')}\n`);
console.log(lines.join('\n'));
