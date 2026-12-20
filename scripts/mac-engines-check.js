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
      const s = await createEngines(base, xmrigFor('darwin', arch)).install();
      r.state = s.state;
      if (s.state !== 'ready') throw new Error(s.message || s.state);
      r.signature = (() => { try { execFileSync('/usr/bin/codesign', ['-v', s.exePath], { stdio: 'pipe' }); return 'valid'; } catch (e) { return String(e.stderr || e.message).trim(); } })();
      r.version = execFileSync(s.exePath, ['--version'], { encoding: 'utf8', timeout: 60000 }).split('\n')[0];
      if (arch === process.arch) {
        // Offline RandomX benchmark (no pool, nothing mined). Prints "benchmark finished in N seconds (X h/s)".
        const log = execFileSync(s.exePath, ['--bench=1M', '--no-color'], { encoding: 'utf8', timeout: 15 * 60 * 1000 });
        r.bench = (log.match(/benchmark finished in[^\n]*/) || ['no result line'])[0];
        r.hugePages = (log.match(/huge pages[^\n]*/i) || [''])[0].trim();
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
