// SPDX-License-Identifier: GPL-3.0-or-later
// XML plist parsing for release checks. Apple's parser and the npm one disagree on odd input (duplicate keys, comments
// inside a key, CDATA), so a plist could mean one thing here and another on a Mac. Only the plain form is accepted.
const plist = require('plist');

const HEAD = /^<\?xml version="1\.0" encoding="UTF-8"\?>\s*<!DOCTYPE plist PUBLIC "-\/\/Apple(?: Computer)?\/\/DTD PLIST 1\.0\/\/EN" "http:\/\/www\.apple\.com\/DTDs\/PropertyList-1\.0\.dtd">\s*<plist version="1\.0">/;
const LEAF = ['key', 'string', 'data', 'integer', 'real', 'date'];

function strictPlist(input) {
  const xml = Buffer.isBuffer(input) ? input.toString('utf8') : input;
  const bad = why => { throw new Error(`plist refused: ${why}`); };
  if (xml.includes('\ufffd') || xml.includes('\0')) bad('not plain UTF-8');
  const head = xml.match(HEAD);
  if (!head) bad('unexpected header');
  const body = xml.slice(head[0].length);
  const end = body.match(/<\/plist>\s*$/);
  if (!end) bad('content after the end');
  const text = body.slice(0, end.index);
  const re = /([^<]*)(<(\/?)([a-z]+)(\/?)>|$)/gy;
  const stack = []; // { tag, keys, key }: key = a <key> is waiting for its value
  let roots = 0, at = 0;
  const value = () => {
    const top = stack.at(-1);
    if (!top) { if (++roots > 1) bad('more than one value'); return; }
    if (top.tag === 'dict') { if (!top.key) bad('a value without a key'); top.key = false; }
  };
  while (at < text.length) {
    re.lastIndex = at;
    const m = re.exec(text);
    if (!m || !m[0]) bad('comment, CDATA, attribute or unknown tag');
    if (m[1].trim()) bad('text outside a value');
    at = re.lastIndex;
    const [, , tag, close, name, self] = m;
    if (!tag) break;
    if (close) { const top = stack.pop(); if (!top || top.tag !== name || top.key) bad(`misplaced </${name}>`); continue; }
    if (self) { if (!['true', 'false', 'dict', 'array', 'string'].includes(name)) bad(`empty <${name}/>`); value(); continue; }
    if (name === 'dict' || name === 'array') { value(); stack.push({ tag: name, keys: new Set(), key: false }); continue; }
    if (!LEAF.includes(name)) bad(`unknown tag <${name}>`);
    const stop = text.indexOf('<', at);
    if (stop < 0 || !text.startsWith(`</${name}>`, stop)) bad(`something inside <${name}>`);
    const raw = text.slice(at, stop);
    if (/&(?!(?:amp|lt|gt|quot|apos);)/.test(raw)) bad('unusual character entity');
    at = stop + name.length + 3;
    // Two decoders can read sloppy base64 (a "-", a "=" in the middle) as different bytes.
    if (name === 'data') { const b = raw.replace(/\s+/g, ''); if (Buffer.from(b, 'base64').toString('base64') !== b) bad('unusual base64'); }
    if (name !== 'key') { value(); continue; }
    const top = stack.at(-1);
    if (!top || top.tag !== 'dict' || top.key) bad('misplaced key');
    if (top.keys.has(raw) || raw !== raw.trim() || !raw) bad(`duplicate or unusual key ${raw}`);
    top.keys.add(raw); top.key = true;
  }
  if (stack.length || roots !== 1) bad('unbalanced');
  return plist.parse(xml);
}

module.exports = { strictPlist };
