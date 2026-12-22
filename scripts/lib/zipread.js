// SPDX-License-Identifier: GPL-3.0-or-later
// Minimal zip reader (no zip64): returns every entry with its bytes, so release checks can read Mac zips on Windows
// without extracting (symlinks stay symlinks: { link: target }, folders are { dir: true }). Duplicate names, unsafe paths,
// encryption or a local header that disagrees with the central directory all throw.
// { canonical: true } (used for our own builds) also requires the one plain layout electron-builder writes: every byte of the
// file belongs to an entry, the index or the end record, in that order. Then there is nothing in the zip that another
// unzipper (macOS's ditto) could see and this one couldn't.
const fs = require('node:fs');
const zlib = require('node:zlib');

const MAX_ENTRY = 1024 ** 3, MAX_TOTAL = 3 * 1024 ** 3;

function readZip(file, { canonical = false } = {}) {
  const buf = fs.readFileSync(file);
  const fail = why => { throw new Error(`${file}: ${why}`); };
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) fail('not a zip');
  const count = buf.readUInt16LE(eocd + 10), cdSize = buf.readUInt32LE(eocd + 12), cdStart = buf.readUInt32LE(eocd + 16);
  let p = cdStart;
  if (count === 0xffff || p === 0xffffffff) fail('zip64 is not supported');
  if (canonical && (eocd !== buf.length - 22 || buf.readUInt16LE(eocd + 20) || buf.readUInt32LE(eocd + 4) || buf.readUInt16LE(eocd + 8) !== count || cdStart + cdSize !== eocd))
    fail('unexpected data around the index');
  const out = new Map(), seen = new Set(); // macOS volumes are usually case-insensitive: Info.plist and info.plist collide
  let next = 0, total = 0;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) fail('bad central directory');
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const ext = buf.readUInt32LE(p + 38), loc = buf.readUInt32LE(p + 42), madeBy = buf[p + 5], disk = buf.readUInt16LE(p + 34);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen), extra = buf.subarray(p + 46 + nlen, p + 46 + nlen + xlen);
    p += 46 + nlen + xlen + clen;
    if (name.split('/').some(s => s === '..' || s === '.') || name.startsWith('/') || name.includes('\\') || name.includes('\0')) fail(`unsafe path ${name}`);
    if (flags & 1) fail(`encrypted entry ${name}`);
    if (buf.readUInt32LE(loc) !== 0x04034b50 || buf.toString('utf8', loc + 30, loc + 30 + buf.readUInt16LE(loc + 26)) !== name) fail(`local header disagrees for ${name}`);
    const key = name.replace(/\/$/, '').normalize('NFC').toLowerCase();
    if (seen.has(key)) fail(`duplicate entry ${name}`);
    seen.add(key);
    const start = loc + 30 + buf.readUInt16LE(loc + 26) + buf.readUInt16LE(loc + 28);
    const mode = ext >>> 16, isDir = name.endsWith('/');
    if (canonical) {
      if (loc !== next) fail(`unlisted data before ${name}`);
      next = start + csize;
      // Local header = index entry: version, flags, method, time, date, CRC and both sizes.
      if (!buf.subarray(loc + 4, loc + 26).equals(buf.subarray(p - 46 - nlen - xlen - clen + 6, p - 46 - nlen - xlen - clen + 28))) fail(`local header disagrees for ${name}`);
      if (flags || clen || disk || madeBy !== 3 || buf.readUInt16LE(loc + 28)) fail(`unusual header for ${name}`);
      if (xlen && !(xlen === 36 && extra.readUInt16LE(0) === 0x000a && extra.readUInt16LE(2) === 32)) fail(`unexpected extra field for ${name}`); // 0x000a = timestamps
      if (/[^\x20-\x7e]/.test(name) || name.includes('//')) fail(`unusual name ${JSON.stringify(name)}`);
      if (!(isDir ? [0o40755] : [0o100644, 0o100755, 0o120755]).includes(mode)) fail(`${name} has mode ${mode.toString(8)}`);
      if (isDir && (csize || usize)) fail(`folder ${name} holds data`);
    }
    if (usize > MAX_ENTRY || (total += usize) > MAX_TOTAL) fail(`${name} is too large`);
    if (isDir) { out.set(name.slice(0, -1), { dir: true }); continue; }
    const raw = buf.subarray(start, start + csize);
    let data = null;
    if (method === 0) data = raw;
    else if (method === 8) {
      const r = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, usize), info: true });
      if (canonical && r.engine.bytesWritten !== csize) fail(`extra data inside ${name}`);
      data = r.buffer;
    }
    if (!data || data.length !== usize || zlib.crc32(data) !== crc) fail(`cannot read ${name}`);
    out.set(name, (mode & 0o170000) === 0o120000 ? { link: data.toString('utf8') } : { data, exec: Boolean(mode & 0o111) });
  }
  if (canonical && (next !== cdStart || p !== eocd)) fail('unlisted data before the index');
  return out;
}

module.exports = { readZip };
