// SPDX-License-Identifier: GPL-3.0-or-later
// Minimal .dmg reader: UDIF image (zlib/raw/zero chunks) holding one HFS+ volume. Returns every file and folder with its
// bytes, like zipread, so release checks can compare a dmg's app with the verified zip on Windows.
// It reads what a Mac mounts from (the partition table, not the labels in the image) and accepts only the one layout our
// builds have: whole disk covered once, one partition, no journal, a consistent catalog. Anything else throws.
const fs = require('node:fs');
const zlib = require('node:zlib');
const { strictPlist } = require('./strictplist');

const MAX_DISK = 2 * 1024 ** 3;
const HFS_GUID = '005346480000aa11aa1100306543ecac'; // 48465300-0000-11AA-AA11-00306543ECAC as stored on disk
const u64 = (b, o) => { const v = b.readBigUInt64BE(o); if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('number out of range'); return Number(v); };
const u64le = (b, o) => { const v = b.readBigUInt64LE(o); if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('number out of range'); return Number(v); };

/** The whole disk image, decompressed: every sector must be written by exactly one chunk. */
function readDisk(file, fail) {
  const buf = fs.readFileSync(file);
  const koly = buf.subarray(buf.length - 512);
  if (koly.toString('latin1', 0, 4) !== 'koly') fail('not a UDIF disk image');
  const dataFork = u64(koly, 0x18), dataLen = u64(koly, 0x20), xmlAt = u64(koly, 0xD8), xmlLen = u64(koly, 0xE0), sectors = u64(koly, 0x1EC);
  // One segment, no resource fork, and data + property list + trailer are the whole file.
  if (koly.readUInt32BE(4) !== 4 || koly.readUInt32BE(8) !== 512 || u64(koly, 0x10) || dataFork || u64(koly, 0x28) || u64(koly, 0x30) || koly.readUInt32BE(0x3C) !== 1 || xmlAt !== dataLen || xmlAt + xmlLen !== buf.length - 512)
    fail('unexpected disk image layout');
  if (sectors * 512 > MAX_DISK) fail('disk image is too large');
  const top = strictPlist(buf.subarray(xmlAt, xmlAt + xmlLen)), rf = top['resource-fork'];
  if (Object.keys(top).join() !== 'resource-fork' || Object.keys(rf).sort().join() !== 'blkx,plst') fail('unexpected disk image parts');
  const disk = Buffer.alloc(sectors * 512);
  let at = 0; // next sector to be written
  for (const b of rf.blkx) {
    const mish = Buffer.from(b.Data);
    if (mish.toString('latin1', 0, 4) !== 'mish' || mish.readUInt32BE(4) !== 1) fail('bad block table');
    const first = u64(mish, 8), count = u64(mish, 16), n = mish.readUInt32BE(200);
    if (first !== at || u64(mish, 24) || mish.length !== 204 + n * 40 || !n) fail(`block table "${b.Name}" does not follow the one before it`);
    let pos = 0;
    for (let i = 0; i < n; i++) {
      const c = 204 + i * 40, type = mish.readUInt32BE(c), start = u64(mish, c + 8), len = u64(mish, c + 16), off = u64(mish, c + 24), size = u64(mish, c + 32);
      if (start !== pos || first + start + len > sectors || off + size > dataLen) fail('chunks overlap, leave gaps or point outside the image');
      if (i === n - 1) { if (type !== 0xffffffff || len || size) fail('block table has no end'); break; }
      const src = buf.subarray(off, off + size), to = (first + start) * 512, bytes = len * 512;
      if (type === 0x80000005) {
        const r = zlib.inflateSync(src, { maxOutputLength: Math.max(1, bytes), info: true });
        if (r.buffer.length !== bytes || r.engine.bytesWritten !== size) fail('bad chunk');
        r.buffer.copy(disk, to);
      } else if (type === 1) { if (size !== bytes) fail('raw chunk has the wrong size'); src.copy(disk, to); }
      else if (type === 2) { if (size) fail('empty chunk holds data'); } // zeros: the buffer already is
      else fail(`unsupported chunk type ${type.toString(16)}`);
      pos += len;
    }
    if (pos !== count) fail('chunks do not cover their partition');
    at += count;
  }
  if (at !== sectors) fail('the image does not cover the whole disk');
  return disk;
}

/** The one HFS+ partition of the GUID partition table, both copies checked. */
function hfsPartition(disk, fail) {
  const last = disk.length / 512 - 1;
  const mbr = disk.subarray(0, 512);
  if (mbr.readUInt16LE(510) !== 0xaa55 || mbr[450] !== 0xee || mbr.readUInt32LE(454) !== 1 || !mbr.subarray(0, 446).every(x => !x) || !mbr.subarray(462, 510).every(x => !x)) fail('unexpected master boot record');
  const header = lba => {
    const h = Buffer.from(disk.subarray(lba * 512, lba * 512 + 512));
    const crc = h.readUInt32LE(16);
    if (h.toString('latin1', 0, 8) !== 'EFI PART' || h.readUInt32LE(12) !== 92) fail('no partition table');
    h.writeUInt32LE(0, 16);
    if (zlib.crc32(h.subarray(0, 92)) !== crc || !h.subarray(92).every(x => !x)) fail('damaged partition table');
    const r = { self: u64le(h, 24), other: u64le(h, 32), table: u64le(h, 72), n: h.readUInt32LE(80), size: h.readUInt32LE(84), crc: h.readUInt32LE(88) };
    if (r.self !== lba || r.n !== 128 || r.size !== 128) fail('unexpected partition table');
    r.entries = disk.subarray(r.table * 512, r.table * 512 + 128 * 128);
    if (zlib.crc32(r.entries) !== r.crc) fail('damaged partition list');
    return r;
  };
  const a = header(1), b = header(last);
  if (a.other !== last || b.other !== 1 || a.table !== 2 || b.table !== last - 32 || !a.entries.equals(b.entries)) fail('the two partition tables disagree');
  if (!a.entries.subarray(128).every(x => !x)) fail('more than one partition');
  const e = a.entries.subarray(0, 128), start = u64le(e, 32), end = u64le(e, 40);
  if (e.toString('hex', 0, 16) !== HFS_GUID || start < 34 || end > last - 33 || end < start) fail('unexpected partition');
  // Nothing hidden in the space around it.
  if (!disk.subarray(34 * 512, start * 512).every(x => !x) || !disk.subarray((end + 1) * 512, (last - 32) * 512).every(x => !x)) fail('data outside the partition');
  return disk.subarray(start * 512, (end + 1) * 512);
}

/** Every record of a B-tree, by its leaf chain; the index must lead to exactly the same leaves in the same order. */
function btree(tree, what, fail) {
  if (tree.readInt8(8) !== 1) fail(`${what}: bad header`);
  const depth = tree.readUInt16BE(14), root = tree.readUInt32BE(16), total = tree.readUInt32BE(20), nodeSize = tree.readUInt16BE(32);
  if (!total) { if (root || depth) fail(`${what}: bad header`); return []; }
  if (nodeSize < 512 || tree.length % nodeSize) fail(`${what}: bad node size`);
  const node = i => { if (!i || (i + 1) * nodeSize > tree.length) fail(`${what}: bad node`); return tree.subarray(i * nodeSize, (i + 1) * nodeSize); };
  const recs = b => Array.from({ length: b.readUInt16BE(10) }, (_, i) => {
    const s = b.readUInt16BE(nodeSize - 2 * (i + 1)), e = b.readUInt16BE(nodeSize - 2 * (i + 2));
    if (s < 14 || e <= s || e > nodeSize) fail(`${what}: bad record`);
    return b.subarray(s, e);
  });
  const leaves = [], seen = new Set();
  const walk = (i, level) => {
    if (seen.has(i)) fail(`${what}: loop`);
    seen.add(i);
    const b = node(i), kind = b.readInt8(8);
    if (b[9] !== level || kind !== (level === 1 ? -1 : 0)) fail(`${what}: bad node type`);
    if (level === 1) { leaves.push(i); return; }
    let prev = null;
    for (const r of recs(b)) {
      const klen = 2 + r.readUInt16BE(0), child = r.readUInt32BE(klen);
      const first = recs(node(child))[0];
      // The index key must be the first key of the node it points to, or a keyed lookup would land somewhere else.
      if (!first || !first.subarray(0, klen).equals(r.subarray(0, klen)) || (prev && prev.equals(r.subarray(0, klen)))) fail(`${what}: index disagrees with its contents`);
      prev = r.subarray(0, klen);
      walk(child, level - 1);
    }
  };
  walk(root, depth);
  if (leaves[0] !== tree.readUInt32BE(24) || leaves.at(-1) !== tree.readUInt32BE(28)) fail(`${what}: index disagrees with its contents`);
  leaves.forEach((l, i) => { if (node(l).readUInt32BE(0) !== (leaves[i + 1] ?? 0)) fail(`${what}: index disagrees with its contents`); });
  const all = leaves.flatMap(l => recs(node(l)));
  if (all.length !== total) fail(`${what}: wrong number of records`);
  return all;
}

const utf16 = b => Buffer.from(b).swap16().toString('utf16le');

function readDmg(file) {
  return readVolume(readDisk(file, why => { throw new Error(`${file}: ${why}`); }), file);
}

/** Every file and folder on a decompressed disk. */
function readVolume(disk, file) {
  const fail = why => { throw new Error(`${file}: ${why}`); };
  const vol = hfsPartition(disk, fail), vh = vol.subarray(1024, 1536);
  if (vh.readUInt16BE(0) !== 0x482B || vh.readUInt16BE(2) !== 4) fail('not an HFS+ volume');
  // Journal replay could change files after this check, so a journaled volume is refused (bit 13).
  if (vh.readUInt32BE(4) & 0x2000 || vh.readUInt32BE(12)) fail('the volume has a journal');
  const blockSize = vh.readUInt32BE(40), blocks = vh.readUInt32BE(44);
  if (blockSize !== 4096 || blocks * blockSize > vol.length || vol.length - blocks * blockSize >= blockSize) fail('volume size does not match its partition');
  if (!vh.subarray(80, 104).equals(Buffer.alloc(24)) && vh.readUInt32BE(80)) fail('the volume is bootable'); // finderInfo[0]: blessed system folder
  const used = new Set();
  const fork = (f, what) => {
    const size = u64(f, 0), total = f.readUInt32BE(12);
    if (total !== Math.ceil(size / blockSize)) fail(`${what} has an unexpected size`);
    const parts = [];
    let got = 0;
    for (let i = 0; i < 8; i++) {
      const start = f.readUInt32BE(16 + i * 8), count = f.readUInt32BE(20 + i * 8);
      if (!count) break;
      if (start + count > blocks) fail(`${what} points outside the volume`);
      for (let b = start; b < start + count; b++) { if (used.has(b)) fail(`${what} shares disk space with another file`); used.add(b); }
      parts.push(vol.subarray(start * blockSize, (start + count) * blockSize));
      got += count;
    }
    if (got !== total) fail(`${what} is fragmented (extents overflow not supported)`);
    return (parts.length === 1 ? parts[0] : Buffer.concat(parts)).subarray(0, size); // one piece: no copy
  };
  const special = (o, what) => fork(vh.subarray(o, o + 80), what);
  if (btree(special(0xC0, 'the extents file'), 'extents', fail).length) fail('fragmented files are not supported');
  // Extended attributes: only the detached signatures codesign leaves on data files (they carry no code).
  for (const r of btree(special(0x160, 'the attributes file'), 'attributes', fail)) {
    const name = utf16(r.subarray(14, 14 + r.readUInt16BE(12) * 2));
    if (!/^com\.apple\.cs\.(CodeDirectory|CodeRequirements|CodeRequirements-1|CodeSignature)$/.test(name)) fail(`unexpected file attribute ${JSON.stringify(name)}`);
  }
  if (u64(vh, 0x1B0)) fail('the volume has a startup file');
  special(0x70, 'the allocation file');

  const folders = new Map(), entries = [], threads = new Map(), keys = new Set();
  for (const r of btree(special(0x110, 'the catalog'), 'catalog', fail)) {
    const klen = r.readUInt16BE(0), parent = r.readUInt32BE(2), nlen = r.readUInt16BE(6);
    if (klen !== 6 + nlen * 2) fail('bad catalog key');
    const name = utf16(r.subarray(8, 8 + nlen * 2)).normalize('NFC');
    const rec = r.subarray(2 + klen), type = rec.readInt16BE(0);
    const key = `${parent}/${name.toLowerCase()}`;
    if (keys.has(key)) fail(`two entries named ${JSON.stringify(name)} in one folder`);
    keys.add(key);
    if (type === 3 || type === 4) { // thread record: where the item with this id lives; must agree with the entry itself
      if (nlen) fail('bad thread record');
      threads.set(parent, { type: type - 2, parent: rec.readUInt32BE(4), name: utf16(rec.subarray(10, 10 + rec.readUInt16BE(8) * 2)).normalize('NFC') });
      continue;
    }
    if (type !== 1 && type !== 2) fail('unknown catalog record');
    if (!name || name === '.' || name === '..' || /[/:]/.test(name)) fail(`unusual file name ${JSON.stringify(name)}`);
    const id = rec.readUInt32BE(8);
    if (type === 1) { if (folders.has(id)) fail('duplicate folder id'); folders.set(id, { parent, name, rec }); } else entries.push({ parent, name, id, rec });
  }
  const checkThread = (id, type, parent, name) => { const t = threads.get(id); if (!t || t.type !== type || t.parent !== parent || t.name !== name) fail(`catalog disagrees about ${JSON.stringify(name)}`); };
  const pathOf = id => {
    const parts = [];
    for (let i = 0; id !== 2; i++) { const f = folders.get(id); if (!f || i > 64) fail('a file is in no folder'); parts.unshift(f.name); id = f.parent; }
    return parts.join('/');
  };
  const root = folders.get(2);
  if (!root || root.parent !== 1) fail('no root folder');
  const out = new Map();
  for (const [id, f] of folders) {
    checkThread(id, 1, f.parent, f.name);
    if (id === 2) continue;
    out.set(pathOf(id), { dir: true, mode: f.rec.readUInt16BE(42) & 0o7777 });
  }
  for (const e of entries) {
    checkThread(e.id, 2, e.parent, e.name);
    const dir = pathOf(e.parent), at = dir ? `${dir}/${e.name}` : e.name;
    const mode = e.rec.readUInt16BE(42), kind = mode & 0o170000;
    if (e.rec.readUInt8(41) || e.rec.readUInt8(40)) fail(`${at} has special file flags (such as HFS compression)`);
    if (e.rec.readUInt32BE(48) === 0x686c6e6b) fail(`${at} is a hard link (not supported)`);
    if (u64(e.rec, 168) || e.rec.readUInt32BE(180)) fail(`${at} has a resource fork`);
    if (kind !== 0o100000 && kind !== 0o120000) fail(`${at} is a special file`);
    const data = fork(e.rec.subarray(88, 168), at);
    out.set(at, kind === 0o120000 ? { link: data.toString('utf8'), mode: mode & 0o7777 } : { data, exec: Boolean(mode & 0o111), mode: mode & 0o7777 });
  }
  return out;
}

module.exports = { readDmg, readDisk, readVolume };
