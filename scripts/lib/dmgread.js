// SPDX-License-Identifier: GPL-3.0-or-later
// Minimal .dmg reader: UDIF image (zlib/raw/zero chunks) holding one HFS+ volume. Returns every file and folder with its
// bytes, like zipread, so release checks can compare a dmg's app with the verified zip on Windows. Anything it does not
// understand (other compression, extra volumes, HFS compression, hard links, fragmented files) throws instead of guessing.
const fs = require('node:fs');
const zlib = require('node:zlib');
const plist = require('plist');

function hfsPartition(file) {
  const buf = fs.readFileSync(file);
  const koly = buf.subarray(buf.length - 512);
  if (koly.toString('latin1', 0, 4) !== 'koly') throw new Error(`${file}: not a UDIF disk image`);
  const dataFork = Number(koly.readBigUInt64BE(0x18));
  const xml = buf.toString('utf8', Number(koly.readBigUInt64BE(0xD8)), Number(koly.readBigUInt64BE(0xD8)) + Number(koly.readBigUInt64BE(0xE0)));
  const blkx = plist.parse(xml)['resource-fork'].blkx;
  // Only partition-table bookkeeping, free space and exactly one HFS+ volume: a second volume would also mount.
  const ok = /^(Protective Master Boot Record \(MBR|GPT Header|GPT Partition Data| \(Apple_Free|disk image \(Apple_HFS|$)/;
  const bad = blkx.filter(b => !ok.test(b.Name));
  const hfs = blkx.filter(b => /Apple_HFS/.test(b.Name));
  if (bad.length || hfs.length !== 1) throw new Error(`${file}: unexpected partitions ${blkx.map(b => b.Name).join(', ')}`);
  const mish = Buffer.from(hfs[0].Data);
  if (mish.toString('latin1', 0, 4) !== 'mish') throw new Error(`${file}: bad block table`);
  const out = Buffer.alloc(Number(mish.readBigUInt64BE(16)) * 512);
  const base = dataFork + Number(mish.readBigUInt64BE(24));
  for (let i = 0, n = mish.readUInt32BE(200); i < n; i++) {
    const c = 204 + i * 40, type = mish.readUInt32BE(c);
    const at = Number(mish.readBigUInt64BE(c + 8)) * 512, len = Number(mish.readBigUInt64BE(c + 16)) * 512;
    const src = buf.subarray(base + Number(mish.readBigUInt64BE(c + 24)), base + Number(mish.readBigUInt64BE(c + 24)) + Number(mish.readBigUInt64BE(c + 32)));
    if (type === 0x80000005) { const d = zlib.inflateSync(src); if (d.length !== len) throw new Error(`${file}: bad chunk`); d.copy(out, at); }
    else if (type === 1) src.copy(out, at);
    else if (type !== 2 && type !== 0 && type !== 0x7ffffffe && type !== 0xffffffff) throw new Error(`${file}: unsupported chunk type ${type.toString(16)}`);
  }
  return out;
}

function readDmg(file) {
  const vol = hfsPartition(file);
  const sig = vol.readUInt16BE(1024);
  if (sig !== 0x482B && sig !== 0x4858) throw new Error(`${file}: not an HFS+ volume`);
  const blockSize = vol.readUInt32BE(1024 + 40);
  const fork = (f, what) => {
    const size = Number(f.readBigUInt64BE(0)), total = f.readUInt32BE(12);
    const parts = [];
    let got = 0;
    for (let i = 0; i < 8; i++) {
      const start = f.readUInt32BE(16 + i * 8), count = f.readUInt32BE(20 + i * 8);
      if (!count) break;
      parts.push(vol.subarray(start * blockSize, (start + count) * blockSize));
      got += count;
    }
    if (got < total) throw new Error(`${file}: ${what} is fragmented (extents overflow not supported)`);
    return Buffer.concat(parts).subarray(0, size);
  };
  const cat = fork(vol.subarray(1024 + 0x110, 1024 + 0x110 + 80), 'catalog');
  const nodeSize = cat.readUInt16BE(14 + 18);
  const folders = new Map([[1, null]]), entries = [];
  for (let node = cat.readUInt32BE(14 + 10); node; ) {
    const o = node * nodeSize;
    if (cat.readInt8(o + 8) !== -1) throw new Error(`${file}: bad catalog leaf`);
    for (let i = 0, n = cat.readUInt16BE(o + 10); i < n; i++) {
      const r = o + cat.readUInt16BE(o + nodeSize - 2 * (i + 1));
      const parent = cat.readUInt32BE(r + 2), nlen = cat.readUInt16BE(r + 6);
      const name = Buffer.from(cat.subarray(r + 8, r + 8 + nlen * 2)).swap16().toString('utf16le').normalize('NFC');
      const d = r + 2 + cat.readUInt16BE(r), type = cat.readInt16BE(d);
      if (type === 1) folders.set(cat.readUInt32BE(d + 8), { parent, name });
      else if (type === 2) entries.push({ parent, name, rec: cat.subarray(d, d + 248) });
    }
    node = cat.readUInt32BE(o);
  }
  const pathOf = id => { const parts = []; for (let f = folders.get(id); f && f.parent !== 1; f = folders.get(f.parent)) parts.unshift(f.name); return parts.join('/'); };
  const out = new Map();
  for (const [id, f] of folders) if (f && f.parent !== 1) out.set(pathOf(id), { dir: true });
  for (const e of entries) {
    const at = [pathOf(e.parent), e.name].filter(Boolean).join('/');
    const mode = e.rec.readUInt16BE(42);
    if (e.rec.readUInt8(41) & 0x20) throw new Error(`${file}: ${at} uses HFS compression (not supported)`);
    if (e.rec.readUInt32BE(48) === 0x686c6e6b) throw new Error(`${file}: ${at} is a hard link (not supported)`);
    if (e.rec.readBigUInt64BE(168)) throw new Error(`${file}: ${at} has a resource fork`);
    const data = fork(e.rec.subarray(88, 168), at);
    out.set(at, (mode & 0o170000) === 0o120000 ? { link: data.toString('utf8') } : { data, exec: Boolean(mode & 0o111) });
  }
  return out;
}

module.exports = { readDmg };
