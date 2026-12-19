'use strict';
// Mining history for the Analytics page: one JSON line every 5 minutes while the app is open, kept on this PC only.
// About 150 bytes a line, so 90 days is under 4 MB.
const fs = require('node:fs');
const path = require('node:path');

const KEEP_DAYS = 90;

function createHistory(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });

  // Drop lines older than KEEP_DAYS once per launch (and any line a crash cut in half).
  try {
    const cutoff = Date.now() - KEEP_DAYS * 864e5;
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(l => { try { return JSON.parse(l).t >= cutoff; } catch { return false; } });
    fs.writeFileSync(file, lines.length ? lines.join('\n') + '\n' : '');
  } catch { /* no history yet */ }

  const append = sample => fs.appendFileSync(file, JSON.stringify(sample) + '\n');

  /** Samples newer than sinceMs, oldest first. */
  function read(sinceMs) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
    const out = [];
    for (const l of text.split('\n')) {
      if (!l) continue;
      try { const s = JSON.parse(l); if (s.t >= sinceMs) out.push(s); } catch { /* skip a damaged line */ }
    }
    return out;
  }

  return { append, read, file };
}

module.exports = { createHistory, KEEP_DAYS };
