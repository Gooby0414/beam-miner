// The Mac release check must catch tampering anywhere in the bundle. Needs a real Mac build in dist-mac (skipped otherwise).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { readZip } = require('../scripts/lib/zipread');
const { readDisk, readVolume } = require('../scripts/lib/dmgread');
const { strictPlist } = require('../scripts/lib/strictplist');
const os = require('node:os');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const version = require('../package.json').version;
const dir = path.join(__dirname, '..', 'dist-mac');
const zip = path.join(dir, `BEAM-Miner-${version}-mac-arm64.zip`);
const have = fs.existsSync(zip) && fs.existsSync(path.join(__dirname, '..', 'runtime', 'electron-cache'));

// A zip in the plain layout the release check requires, with hooks to bend it.
function makeZip(entries, { gapAfter = -1, comment = '', localName = null } = {}) {
  const parts = [], cd = []; let at = 0;
  entries.forEach(([name, text, mode = 0o100644], i) => {
    const data = Buffer.from(text), n = Buffer.from(name), h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(10, 4); h.writeUInt32LE(zlib.crc32(data), 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c[4] = 0x3f; c[5] = 3; h.copy(c, 6, 4, 30); c.writeUInt32LE((mode << 16) >>> 0, 38); c.writeUInt32LE(at, 42);
    cd.push(c, n); parts.push(h, localName && i === 0 ? Buffer.from(localName) : n, data); at += 30 + n.length + data.length;
    if (gapAfter === i) { const g = Buffer.alloc(37, 1); parts.push(g); at += g.length; }
  });
  const index = Buffer.concat(cd), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(entries.length, 8); e.writeUInt16LE(entries.length, 10); e.writeUInt32LE(index.length, 12); e.writeUInt32LE(at, 16); e.writeUInt16LE(comment.length, 20);
  return Buffer.concat([...parts, index, e, Buffer.from(comment, 'latin1')]);
}

test('release zips must have one plain layout: nothing hidden from this reader that another unzipper could see', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'beam-zip-')), 'a.zip');
  const read = buf => { fs.writeFileSync(file, buf); return readZip(file, { canonical: true }); };
  const ok = [['A/', '', 0o40755], ['A/x', 'hello'], ['A/run', 'bin', 0o100755], ['A/l', 'x', 0o120755]];
  assert.equal(read(makeZip(ok)).get('A/x').data.toString(), 'hello');
  assert.throws(() => read(makeZip(ok, { gapAfter: 1 })), /unlisted data/);                       // a local entry no index record names
  assert.throws(() => read(makeZip(ok, { gapAfter: 3 })), /unlisted data/);
  assert.throws(() => read(makeZip(ok, { comment: 'x' })), /around the index/);
  assert.throws(() => read(makeZip(ok, { comment: makeZip([['B', 'evil']]).toString('latin1') })), /around the index|unlisted|disagrees|bad central/); // second end record in the comment
  assert.throws(() => read(makeZip(ok, { localName: 'B/' })), /local header disagrees/);
  assert.throws(() => read(Buffer.concat([Buffer.from('MZ'), makeZip(ok)])), /./);
  assert.throws(() => read(makeZip([['A/x', '1'], ['A/X', '2']])), /duplicate/);
  assert.throws(() => read(makeZip([['A/x', '1', 0o104755]])), /mode/);                           // setuid
  assert.throws(() => read(makeZip([['A/x', '1', 0o100666]])), /mode/);
  assert.throws(() => read(makeZip([['A/../../x', '1']])), /unsafe path/);
  const crc = makeZip(ok); crc[crc.indexOf('hello')] ^= 1;
  assert.throws(() => read(crc), /cannot read/);
});

test('plists that two parsers could read differently are refused', () => {
  const doc = b => `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">${b}</plist>\n`;
  assert.deepEqual(strictPlist(doc('<dict><key>a</key><string>1 &amp; 2</string><key>b</key><array><true/><integer>3</integer></array></dict>')), { a: '1 & 2', b: [true, 3] });
  for (const b of ['<dict><key>a</key><string>1</string><key>a</key><string>2</string></dict>', '<dict><key><!--a-->b</key><string>1</string></dict>', '<dict><!-- x --></dict>',
    '<dict><key>a</key><string><![CDATA[x]]></string></dict>', '<dict><key>a</key></dict>', '<dict><string>1</string></dict>', '<dict/><dict/>', '<dict>x</dict>', '<dict><key a="1">a</key><true/></dict>', '<string>&#65;</string>'])
    assert.throws(() => strictPlist(doc(b)), /plist refused/, b);
  assert.throws(() => strictPlist(doc('<dict/>') + '<x/>'), /plist refused/);
});

/** Wraps a whole raw disk in a minimal disk image. */
function makeDmg(disk, tweak = () => {}) {
  const n = disk.length / 512, mish = Buffer.alloc(204 + 80);
  mish.write('mish', 0, 'latin1'); mish.writeUInt32BE(1, 4); mish.writeBigUInt64BE(BigInt(n), 16); mish.writeUInt32BE(2, 200);
  mish.writeUInt32BE(1, 204); mish.writeBigUInt64BE(BigInt(n), 220); mish.writeBigUInt64BE(BigInt(disk.length), 236);
  mish.writeUInt32BE(0xffffffff, 244); mish.writeBigUInt64BE(BigInt(n), 252);
  tweak(mish);
  const xml = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>resource-fork</key><dict><key>blkx</key><array><dict><key>Name</key><string>disk image (Apple_HFS : 4)</string><key>Data</key><data>${mish.toString('base64')}</data></dict></array><key>plst</key><array/></dict></dict></plist>`);
  const k = Buffer.alloc(512);
  k.write('koly', 0, 'latin1'); k.writeUInt32BE(4, 4); k.writeUInt32BE(512, 8); k.writeUInt32BE(1, 12); k.writeUInt32BE(1, 0x3C);
  k.writeBigUInt64BE(BigInt(disk.length), 0x20); k.writeBigUInt64BE(BigInt(disk.length), 0xD8); k.writeBigUInt64BE(BigInt(xml.length), 0xE0); k.writeBigUInt64BE(BigInt(n), 0x1EC);
  return Buffer.concat([disk, xml, k]);
}

test('disk image chunks must cover the disk exactly once', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beam-dmg-')), file = path.join(tmp, 'a.dmg');
  const disk = crypto.randomBytes(64 * 512);
  const read = tweak => { fs.writeFileSync(file, makeDmg(disk, tweak)); return readDisk(file, why => { throw new Error(why); }); };
  try {
    assert.ok(read().equals(disk));
    assert.throws(() => read(m => m.writeBigUInt64BE(1n, 212)), /overlap|gaps/);
    assert.throws(() => read(m => m.writeBigUInt64BE(BigInt(disk.length - 512), 236)), /wrong size/);
    assert.throws(() => read(m => m.writeBigUInt64BE(1n, 8)), /does not follow/);
    assert.throws(() => read(m => { m.writeBigUInt64BE(63n, 220); m.writeBigUInt64BE(BigInt(63 * 512), 236); }), /no end|cover|gaps/);
    assert.throws(() => read(m => m.writeUInt32BE(0x80000006, 204)), /unsupported chunk/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('a disk image is read the way a Mac mounts it: tampered partition tables and volumes are refused', { skip: !have && 'no dist-mac build here' }, () => {
  const d = readDisk(path.join(dir, 'BEAM-Miner-mac-arm64.dmg'), why => { throw new Error(why); });
  const last = d.length / 512 - 1, HFS = 40 * 512, u32 = o => d.readUInt32BE(o);
  const cat = HFS + u32(HFS + 1024 + 0x110 + 16) * 4096, headEnd = cat + u32(HFS + 1024 + 0x110 + 20) * 4096;
  // One 270 MB disk in memory: each change is made in place and undone (they are all in its first MB or last 33 sectors).
  const head = Buffer.from(d.subarray(0, headEnd)), tail = Buffer.from(d.subarray((last - 33) * 512));
  const read = mutate => { try { mutate(); return readVolume(d, 't'); } finally { head.copy(d, 0); tail.copy(d, (last - 33) * 512); } };
  // Rewrites both partition tables with valid checksums, as an attacker would.
  const reseal = () => { for (const [h, t] of [[512, 1024], [last * 512, (last - 32) * 512]]) { d.copy(d, t, 1024, 1024 + 16384); d.writeUInt32LE(zlib.crc32(d.subarray(t, t + 16384)), h + 88); d.writeUInt32LE(0, h + 16); d.writeUInt32LE(zlib.crc32(d.subarray(h, h + 92)), h + 16); } };
  const files = read(() => {}).size;
  assert.ok(files > 600);
  assert.equal(read(reseal).size, files, 'resealing alone changes nothing');
  assert.throws(() => read(() => { d.copy(d, 1024 + 128, 1024, 1024 + 128); reseal(); }), /more than one partition/);
  assert.throws(() => read(() => { d.writeBigUInt64LE(48n, 1024 + 32); reseal(); }), /data outside|not an HFS/); // partition moved, label unchanged
  assert.throws(() => read(() => { d[1024 + 40] ^= 1; }), /damaged partition list/);
  assert.throws(() => read(() => { d[(last - 32) * 512 + 200] = 1; }), /damaged|disagree/); // only the backup table
  assert.throws(() => read(() => { d[446 + 4] = 0xaf; }), /master boot record/);
  assert.throws(() => read(() => { d[HFS + 1024 + 6] |= 0x20; }), /journal/);
  assert.throws(() => read(() => { const at = d.subarray(0, headEnd).indexOf(Buffer.from('com.apple.cs.CodeDirectory', 'utf16le').swap16()); assert.ok(at > 0); d[at + 1] ^= 1; }), /attribute/);
  // The catalog's index and its leaf chain must tell the same story.
  const root = cat + u32(cat + 16) * 4096, leaf = cat + u32(cat + 24) * 4096;
  assert.throws(() => read(() => { d[root + d.readUInt16BE(root + 4094) + 3] ^= 1; }), /index disagrees/);
  assert.throws(() => read(() => { d.writeUInt32BE(0, leaf); }), /index disagrees/);
  assert.equal(read(() => {}).size, files, 'and every change was undone');
});
