// SPDX-License-Identifier: GPL-3.0-or-later
// CI only (GitHub's macOS runner): installs XMRig through the app's own installer (pinned URL + SHA-256)
// for each Mac chip, checks the binary runs, and benchmarks RandomX on the runner's own chip.
// Writes engine-test.json. Exits non-zero if an engine can't be installed or run.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createEngines, xmrigFor } = require('../src/main/engines');

(async () => {
  const out = {};
  let failed = false;
  for (const arch of ['arm64', 'x64']) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), `beam-${arch}-`));
    const r = out[arch] = {};
    try {
      const eng = createEngines(base, xmrigFor('darwin', arch));
      const s = await eng.install().catch(() => eng.install()); // one retry for a dropped download
      r.state = s.state;
      if (s.state !== 'ready') throw new Error(s.message || s.state);
      r.signature = (() => { try { execFileSync('/usr/bin/codesign', ['-v', s.exePath], { stdio: 'pipe' }); return 'valid'; } catch (e) { return String(e.stderr || e.message).trim(); } })();
      r.version = execFileSync(s.exePath, ['--version'], { encoding: 'utf8', timeout: 60000 }).split('\n')[0];
      if (arch === process.arch) {
        // Offline RandomX stress run for 2 minutes (no pool, nothing mined), then read XMRig's own speed line.
        let log = '';
        try { execFileSync(s.exePath, ['--stress', '--no-color', '--print-time=15'], { encoding: 'utf8', timeout: 120 * 1000 }); }
        catch (err) { log = String(err.stdout || ''); }
        const speeds = log.match(/speed 10s\/60s\/15m[^\n]*/g) || [];
        r.bench = speeds.at(-1) || 'no speed line';
        r.hugePages = (log.match(/huge pages[^\n]*/i) || [''])[0].trim();
        if (!speeds.length) throw new Error(`no hashrate after 2 minutes: ${log.slice(-400)}`);
      }
    } catch (err) {
      r.error = String(err.stderr || err.message).trim().slice(0, 500);
      failed = true;
    }
  }
  fs.writeFileSync('engine-test.json', JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
  process.exit(failed ? 1 : 0);
})();
