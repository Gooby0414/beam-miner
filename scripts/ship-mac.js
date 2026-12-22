// SPDX-License-Identifier: GPL-3.0-or-later
// npm run ship:mac — build on GitHub's macOS runner, sign the checksums here, publish the rolling "mac-beta" pre-release.
// 1. HEAD must be pushed (the runner builds origin/main).  2. Runs .github/workflows/mac.yml and waits for it.
// 3. Downloads the zips/dmgs, adds install.sh, writes + signs SHA256SUMS (release key stays on this PC).
// 4. Points the mac-beta tag at HEAD and replaces the release's files. Installed Macs update themselves from it.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...opts })?.trim() ?? '';
const gh = (...args) => sh('gh', args);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const TAG = 'mac-beta';
const REPORTS = /^(smoke-mac(-arm64)?\.(json|log)|engine-test\.(json|log))$/; // the runner's text reports
const version = require('../package.json').version;

(async () => {
  sh('git', ['fetch', '-q', 'origin', 'main']);
  const head = sh('git', ['rev-parse', 'HEAD']);
  if (head !== sh('git', ['rev-parse', 'origin/main'])) throw new Error('Push your commits first: the macOS runner builds origin/main.');
  // The build is checked against this checkout, so it has to be exactly the pushed commit.
  if (sh('git', ['status', '--porcelain', '--untracked-files=no'])) throw new Error('Commit or stash your changes first: the Mac build is verified against this checkout.');

  // `npm run ship:mac -- <run id>` publishes an already finished build instead of starting a new one.
  const reuse = process.argv[2];
  const started = Date.now();
  if (!reuse) gh('workflow', 'run', 'mac.yml', '--ref', 'main');
  let run = reuse ? { databaseId: reuse } : null;
  for (let i = 0; i < 30 && !run; i++) {
    await sleep(4000);
    run = JSON.parse(gh('run', 'list', '--workflow', 'mac.yml', '--limit', '5', '--json', 'databaseId,headSha,createdAt'))
      .find(r => r.headSha === head && Date.parse(r.createdAt) >= started - 60000);
  }
  if (!run) throw new Error('Could not find the macOS workflow run.');
  // Only sign a build of this exact commit, made by mac.yml from main (also when a run id is passed in).
  const info = JSON.parse(gh('run', 'view', String(run.databaseId), '--json', 'headSha,headBranch,workflowName,event'));
  if (info.headSha !== head || info.headBranch !== 'main' || info.workflowName !== 'macOS build' || info.event !== 'workflow_dispatch')
    throw new Error(`Run ${run.databaseId} is not a macOS build of this commit on main (${info.workflowName}, ${info.headBranch}, ${info.headSha.slice(0, 7)}).`);
  // Started by you, first attempt: a re-run by someone else with repo access could have changed the workflow inputs.
  const me = gh('api', 'user', '--jq', '.login');
  const api = JSON.parse(gh('api', `repos/Gooby0414/beam-miner/actions/runs/${run.databaseId}`));
  if (api.run_attempt !== 1 || api.triggering_actor?.login !== me || api.actor?.login !== me || api.path !== '.github/workflows/mac.yml')
    throw new Error(`Run ${run.databaseId} was not started by ${me} on its first attempt; not signing it.`);
  console.log(`macOS build: run ${run.databaseId}, waiting (about 15 minutes)…`);
  try { execFileSync('gh', ['run', 'watch', String(run.databaseId), '--exit-status', '--interval', '30'], { cwd: root, stdio: 'inherit' }); }
  catch { throw new Error(`The macOS build failed. Logs: gh run view ${run.databaseId} --log-failed`); }

  const out = path.join(root, 'dist-mac');
  fs.rmSync(out, { recursive: true, force: true });
  gh('run', 'download', String(run.databaseId), '-n', 'beam-miner-mac', '-D', out);
  const sub = path.join(out, 'dist'); // the artifact keeps the zips/dmgs under dist/
  if (fs.existsSync(sub)) { for (const f of fs.readdirSync(sub)) fs.renameSync(path.join(sub, f), path.join(out, f)); fs.rmdirSync(sub); }
  for (const f of fs.readdirSync(out)) if (REPORTS.test(f)) console.log(`--- ${f}\n${fs.readFileSync(path.join(out, f), 'utf8').slice(0, 2000).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '?')}`); // no terminal escape codes from the runner
  // Sign only the files we expect: anything else in the artifact is deleted, never signed or uploaded.
  const expected = ['arm64', 'x64'].flatMap(a => [`BEAM-Miner-${version}-mac-${a}.zip`, `BEAM-Miner-mac-${a}.dmg`]);
  for (const f of expected) if (!fs.existsSync(path.join(out, f))) throw new Error(`Missing ${f} from the build.`);
  for (const f of fs.readdirSync(out)) if (!expected.includes(f) && !REPORTS.test(f)) { console.log(`ignoring unexpected file ${f}`); fs.rmSync(path.join(out, f), { recursive: true, force: true }); }
  sh(process.execPath, [path.join('scripts', 'verify-mac-build.js'), out], { stdio: 'inherit' }); // throws if the app code differs from this checkout
  fs.writeFileSync(path.join(out, 'install.sh'), fs.readFileSync(path.join(root, 'scripts', 'install-mac.sh'), 'utf8').replace(/\r\n/g, '\n')); // bash on macOS chokes on Windows line endings
  for (const f of fs.readdirSync(out)) if (REPORTS.test(f)) fs.rmSync(path.join(out, f)); // printed above; nothing else from the runner stays on this PC
  sh(process.execPath, [path.join('scripts', 'release.js'), out], { stdio: 'inherit' });
  if (!fs.existsSync(path.join(out, 'SHA256SUMS.txt.sig'))) throw new Error('Not signed: the release key is missing, so Macs would refuse the update.');

  let exists = true;
  try { gh('release', 'view', TAG, '--json', 'tagName'); } catch { exists = false; }
  if (!exists) {
    gh('release', 'create', TAG, '--prerelease', '--target', head, '--title', 'BEAM Miner for macOS (beta)',
      '--notes', 'Rolling macOS beta. Install: open Terminal and paste\n\n```\ncurl -fsSL https://github.com/Gooby0414/beam-miner/releases/download/mac-beta/install.sh | bash\n```\n\nOr download the .dmg for your Mac (Apple Silicon = arm64, Intel = x64). Not notarized by Apple yet: after opening the dmg app once, go to System Settings > Privacy & Security > Open Anyway. Installed copies update themselves.');
  } else {
    sh('git', ['push', '-f', '-q', 'origin', `${head}:refs/tags/${TAG}`]);
  }
  const files = fs.readdirSync(out).filter(f => fs.statSync(path.join(out, f)).isFile());
  for (const f of files) {
    for (let i = 1; ; i++) {
      try { gh('release', 'upload', TAG, path.join(out, f), '--clobber'); console.log(`uploaded ${f}`); break; }
      catch (err) { if (i === 3) throw err; console.log(`retrying ${f}`); }
    }
  }
  const stale = JSON.parse(gh('release', 'view', TAG, '--json', 'assets')).assets.map(a => a.name).filter(n => !files.includes(n));
  for (const n of stale) gh('release', 'delete-asset', TAG, n, '--yes');
  console.log(`\nPublished ${version} to ${TAG}. Install: curl -fsSL https://github.com/Gooby0414/beam-miner/releases/download/${TAG}/install.sh | bash`);
})().catch(err => { console.error(err.message); process.exit(1); });
