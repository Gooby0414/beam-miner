// SPDX-License-Identifier: GPL-3.0-or-later
// Minimal zip reader (no zip64): returns every entry with its bytes, so release checks can read Mac zips on Windows
// without extracting (symlinks stay symlinks: { link: target }, folders are { dir: true }). Strict on purpose: duplicate names,
// unsafe paths, encryption or a local header that disagrees with the central directory all throw, so the files checked here are
// the files macOS's ditto will extract.
const fs = require('node:fs');
const zlib = require('node:zlib');

function readZip(file) {
  const buf = fs.readFileSync(file);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error(`${file}: not a zip`);
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || p === 0xffffffff) throw new Error(`${file}: zip64 is not supported`);
  const out = new Map(), seen = new Set(); // macOS volumes are usually case-insensitive: Info.plist and info.plist collide
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error(`${file}: bad central directory`);
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const ext = buf.readUInt32LE(p + 38), loc = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    p += 46 + nlen + xlen + clen;
    if (name.split('/').some(s => s === '..' || s === '.') || name.startsWith('/') || name.includes('\\') || name.includes('\0')) throw new Error(`${file}: unsafe path ${name}`);
    if (flags & 1) throw new Error(`${file}: encrypted entry ${name}`);
    if (buf.readUInt32LE(loc) !== 0x04034b50 || buf.toString('utf8', loc + 30, loc + 30 + buf.readUInt16LE(loc + 26)) !== name) throw new Error(`${file}: local header disagrees for ${name}`);
    const key = name.replace(/\/$/, '').toLowerCase();
    if (seen.has(key)) throw new Error(`${file}: duplicate entry ${name}`);
    seen.add(key);
    if (name.endsWith('/')) { out.set(name.slice(0, -1), { dir: true }); continue; }
    const start = loc + 30 + buf.readUInt16LE(loc + 26) + buf.readUInt16LE(loc + 28);
    const raw = buf.subarray(start, start + csize);
    const data = method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw) : null;
    if (!data || data.length !== usize) throw new Error(`${file}: cannot read ${name}`);
    const mode = ext >>> 16;
    out.set(name, (mode & 0o170000) === 0o120000 ? { link: data.toString('utf8') } : { data, exec: Boolean(mode & 0o111) });
  }
  return out;
}

module.exports = { readZip };
