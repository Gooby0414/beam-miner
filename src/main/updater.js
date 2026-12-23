// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 BEAM
//
// Signed auto-update, without a paid code-signing certificate:
// 1. Read the latest release from the official GitHub repo.
// 2. Download SHA256SUMS.txt and SHA256SUMS.txt.sig. The .sig is an Ed25519 signature made with
//    BEAM's offline release key; the matching public key is below and in /release-key.pub.pem.
// 3. Refuse to continue unless the signature verifies.
// 4. Download the installer (or portable exe) and refuse it unless its SHA-256 matches the signed list.
// 5. Only then run it: the installer silently updates in place and relaunches the app.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { spawn } = require('node:child_process');
const net = require('./net');

// ponytail: repo is a constant until the owner confirms the official account; change here and in package.json.
const REPO = 'Gooby0414/beam-miner';
const RELEASE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEARsn/7zfeEWfNUgKzMYXQWh6i613KlMHltn8f9tqzalM=
-----END PUBLIC KEY-----`;

/** true if version a is newer than b ("1.10.0" > "1.9.3"). Pre-release tags are ignored. */
function isNewer(a, b) {
  const pa = a.replace(/^v/, '').split(/[.-]/).slice(0, 3).map(Number);
  const pb = b.replace(/^v/, '').split(/[.-]/).slice(0, 3).map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}

/** "hash  name" lines (sha256sum format) -> Map(name -> hash). */
function parseSums(text) {
  const map = new Map();
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^([a-f0-9]{64}) [ *]?(.+)$/i);
    if (m) map.set(m[2].trim(), m[1].toLowerCase());
  }
  return map;
}

/** The release version a signed checksum file was made for (its '# version X.Y.Z' line), or null. */
const signedVersion = text => text.match(/^# version (\d+\.\d+\.\d+)\r?$/m)?.[1] ?? null;

function verifySignature(text, sigBase64, publicKeyPem = RELEASE_PUBLIC_KEY) {
  try {
    return crypto.verify(null, Buffer.from(text, 'utf8'), publicKeyPem, Buffer.from(sigBase64.trim(), 'base64'));
  } catch {
    return false;
  }
}

// macOS builds ship as a zip per chip (arm64 = Apple Silicon, x64 = Intel) in the same GitHub release as Windows.
// (0.6.0-0.6.2 read a separate "mac-beta" release; ship-mac keeps it current so those copies can reach this version.)
const assetName = (kind, version, arch = process.arch) => kind === 'mac' ? `BEAM-Miner-${version}-mac-${arch}.zip` : `BEAM-Miner-${version}-${kind}.exe`;

function installKind(app) {
  if (process.platform === 'darwin') return app.isPackaged ? 'mac' : 'source';
  if (process.env.PORTABLE_EXECUTABLE_DIR) return 'portable';
  return app.isPackaged ? 'setup' : 'source';
}

/** Highest "BEAM-Miner-X.Y.Z-<kind>.exe" (or "-mac-<arch>.zip") listed in a checksum file. */
function latestInSums(sums, kind, arch = process.arch) {
  let best = null;
  for (const name of parseSums(sums).keys()) {
    const m = name.match(/^BEAM-Miner-(\d+\.\d+\.\d+)-(setup\.exe|portable\.exe|mac-(?:arm64|x64)\.zip)$/);
    if (m && m[2] === assetName(kind, m[1], arch).slice(`BEAM-Miner-${m[1]}-`.length) && (!best || isNewer(m[1], best))) best = m[1];
  }
  return best;
}

/** macOS: the .app bundle this process runs from, e.g. /Applications/BEAM Miner.app. */
const macBundle = () => path.resolve(process.execPath, '..', '..', '..');

/**
 * Starts a program from another thread and resolves to its process id (or undefined). Windows checks a new 120 MB installer
 * inside the start call itself, for seconds on some PCs, and on the main thread that froze the app until Windows closed it.
 */
function startInWorker(file, args) {
  const { Worker } = require('node:worker_threads');
  return new Promise((resolve, reject) => {
    const w = new Worker(`const { workerData: [file, args], parentPort } = require('node:worker_threads');
      const child = require('node:child_process').spawn(file, args, { detached: true, stdio: 'ignore' });
      child.on('error', () => {}); child.unref(); parentPort.postMessage(child.pid);`, { eval: true, workerData: [file, args] });
    w.once('message', resolve);
    w.once('error', reject);
  });
}

/**
 * @param {string|null} localFolder  Developer channel: a build output folder on this PC (e.g. the repo's dist/).
 *   Builds there must carry the same Ed25519-signed SHA256SUMS as GitHub releases; nothing unsigned installs.
 */
function createUpdater(app, currentVersion, { localFolder = null, startAside = startInWorker } = {}) {
  const kind = installKind(app);
  let state = { status: 'idle', kind, currentVersion, source: localFolder ? 'local' : 'github' };
  let readyFile = null, readyHash = null;
  let installing = false;
  const set = patch => { state = { ...state, ...patch, checkedAt: patch.status === 'checking' ? state.checkedAt : new Date().toISOString() }; };

  async function text(url, purpose) {
    const res = await net.request(url, { purpose });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${path.basename(new URL(url).pathname)}`);
    return res.text();
  }

  /** Copy a stream to `file`, returning its SHA-256. */
  async function save(stream, file) {
    const hash = crypto.createHash('sha256');
    stream.on('data', chunk => hash.update(chunk));
    await pipeline(stream, fs.createWriteStream(file));
    return hash.digest('hex');
  }

  // Each source returns null (no release) or { latest, sums, sig, fetch(file) -> sha256 }.
  async function fromGitHub() {
    const res = await net.request(`https://api.github.com/repos/${REPO}/releases/latest`,
      { purpose: 'Update check', accept: 'application/vnd.github+json' });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status}`);
    const rel = await res.json();
    const latest = String(rel.tag_name || '').replace(/^v/, '');
    if (!isNewer(latest, currentVersion) || kind === 'source') return { latest };
    const find = name => rel.assets?.find(a => a.name === name)?.browser_download_url;
    const [sumsUrl, sigUrl, exeUrl] = [find('SHA256SUMS.txt'), find('SHA256SUMS.txt.sig'), find(assetName(kind, latest))];
    if (!sumsUrl || !sigUrl) throw new Error('This release is not signed, so it will not be installed.');
    if (!exeUrl) throw new Error(`This release has no ${assetName(kind, latest)}.`);
    return {
      latest, sums: await text(sumsUrl, 'Update checksums'), sig: await text(sigUrl, 'Update signature'),
      async fetch(file) {
        const dl = await net.request(exeUrl, { purpose: 'Update download', stallMs: 120000 });
        if (!dl.ok) throw new Error(`Download failed: HTTP ${dl.status}`);
        return save(Readable.fromWeb(dl.body), file);
      },
    };
  }


  async function fromFolder() {
    const read = f => fs.readFileSync(path.join(localFolder, f), 'utf8');
    if (!fs.existsSync(path.join(localFolder, 'SHA256SUMS.txt'))) return null;
    const sums = read('SHA256SUMS.txt');
    const latest = latestInSums(sums, kind === 'source' ? 'setup' : kind);
    if (!latest) return null;
    if (!fs.existsSync(path.join(localFolder, 'SHA256SUMS.txt.sig'))) throw new Error('The local build is not signed, so it will not be installed.');
    return {
      latest, sums, sig: read('SHA256SUMS.txt.sig'),
      fetch: file => save(fs.createReadStream(path.join(localFolder, assetName(kind, latest))), file),
    };
  }

  const dir = path.join(app.getPath('userData'), 'updates'); // not the shared temp folder
  /** Deletes old downloads and markers, except these. */
  function tidy(...keep) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { /* nothing downloaded yet */ }
    for (const f of names) if (!keep.includes(f)) try { fs.rmSync(path.join(dir, f), { recursive: true, force: true }); } catch { /* still in use: next time */ }
  }
  const hashOf = async file => { const h = crypto.createHash('sha256'); for await (const c of fs.createReadStream(file)) h.update(c); return h.digest('hex'); };

  async function check() {
    if (['checking', 'downloading', 'ready'].includes(state.status) || installing) return state;
    set({ status: 'checking', message: localFolder ? 'Checking the local build folder…' : 'Checking GitHub for a new release…' });
    try {
      const rel = localFolder ? await fromFolder() : await fromGitHub();
      if (!rel) { set({ status: 'up-to-date', message: localFolder ? 'No signed builds in the local folder yet.' : 'No releases published yet.' }); return state; }
      const { latest } = rel;
      if (!isNewer(latest, currentVersion)) { tidy(); set({ status: 'up-to-date', latest, message: `You have the latest version (${currentVersion}).` }); return state; }
      if (kind === 'source') { set({ status: 'available', latest, message: `Version ${latest} is out. You are running from source: use git pull.` }); return state; }
      if (kind === 'mac' && !macCanReplace()) { set({ status: 'available', latest, message: /^\/Applications\//.test(macBundle()) ? `Version ${latest} is out. Another account on this Mac installed BEAM Miner, so only that account can update it.`
        : `Version ${latest} is out. Move BEAM Miner into Applications (or run the install command again) so it can update itself.` }); return state; }

      if (!verifySignature(rel.sums, rel.sig)) throw new Error('The update signature is invalid. The update was refused.');
      if (signedVersion(rel.sums) !== latest) throw new Error(`The signed checksums are not for version ${latest}. The update was refused.`);
      const exe = assetName(kind, latest);
      const expected = parseSums(rel.sums).get(exe);
      if (!expected) throw new Error(`${exe} is not in the signed checksum list.`);

      set({ status: 'downloading', latest, message: `Getting ${latest}…` });
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      let file = path.join(dir, exe);
      // An install that was tried and still left this version here waits a day before trying again, so it can't loop.
      tidy(exe, `${exe}.failed`);
      const failed = `${file}.failed`;
      if (fs.existsSync(failed) && Date.now() - fs.statSync(failed).mtimeMs > 86400000) fs.rmSync(failed, { force: true });
      if (fs.existsSync(failed)) { set({ status: 'available', latest, message: `Version ${latest} could not be installed automatically. ${kind === 'mac' ? 'Run the install command again' : `Download it from github.com/${REPO}/releases`} to update.` }); return state; }
      // Portable: the new version may already sit beside this old one (you opened the old file again).
      const beside = kind === 'portable' ? path.join(process.env.PORTABLE_EXECUTABLE_DIR, exe) : null;
      if (beside && fs.existsSync(beside) && await hashOf(beside) === expected) file = beside;
      else if (await rel.fetch(file) !== expected) {
        fs.rmSync(file, { force: true });
        throw new Error('The update file does not match the signed checksum. It was deleted.');
      }
      readyFile = file; readyHash = expected;
      set({ status: 'ready', latest, message: `Version ${latest} is verified. ${kind === 'portable' ? 'Press "Restart and update" to switch to it.' : needsAdmin() ? 'Press "Restart and update" to install it (Windows asks for administrator permission, because it was installed for all users).' : 'It installs when you close BEAM Miner, or restart now.'}` });
    } catch (err) {
      set({ status: 'error', message: err.message });
    }
    return state;
  }

  /** Installed for all users: its folder can't be written without administrator rights, so no update may start by itself. */
  // shortcut: goes by the folder; an all-users install in a folder anyone can write to still shows Windows' prompt unasked
  const needsAdmin = () => {
    if (kind !== 'setup') return false;
    const probe = path.join(path.dirname(process.execPath), `.beam-${process.pid}`);
    try { fs.writeFileSync(probe, ''); fs.rmSync(probe); return false; } catch { return true; }
  };

  // Starting the install. False (with the reason in status) if it couldn't: the app then just keeps running.
  function notStarted(err) {
    installing = false; readyFile = null;
    set({ status: 'error', message: `The update couldn't start: ${err.message}` });
    return false;
  }
  function started(file, pid) {
    // The new version removes this; still here next time = it was tried and didn't install. Written only now: an app closed
    // before the installer got going has tried nothing, so its next launch may update right away.
    if (kind === 'setup') fs.writeFileSync(`${readyFile}.failed`, '');
    if (!pid) throw new Error(`${path.basename(file)} did not start (antivirus may have blocked it).`);
    return true;
  }
  /** While closing: no window is left to freeze, and nothing can be waited for. */
  function installNow() {
    try {
      const cmd = prepareInstall(false);
      if (!cmd) return false;
      const child = spawn(...cmd, { detached: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
      return started(cmd[0], child.pid);
    } catch (err) { return notStarted(err); }
  }
  async function installAside() {
    try {
      const cmd = prepareInstall(true);
      return cmd ? started(cmd[0], await startAside(...cmd)) : false;
    } catch (err) { return notStarted(err); }
  }

  /** Checks the verified file once more and returns [program, arguments] to start, or false if there is nothing to install. */
  function prepareInstall(relaunch) {
    if (installing || state.status !== 'ready' || !readyFile) return false;
    // Check the file again right before running it: it may have been changed on disk since it was verified.
    let now = null;
    try { now = crypto.createHash('sha256').update(fs.readFileSync(readyFile)).digest('hex'); } catch { /* missing */ }
    if (now !== readyHash) { fs.rmSync(readyFile, { force: true }); readyFile = null; set({ status: 'error', message: 'The downloaded update changed after it was checked, so it was deleted. It will download again.' }); return false; }
    installing = true;
    if (kind === 'mac') {
      // A small shell script waits for this app to exit, swaps in the verified bundle, and reopens it if asked.
      // Paths and the hash go in as arguments ($1..$5), never pasted into the script text.
      const script = [
        // Wait up to 5 minutes for this app to exit (a reused PID can't keep the script waiting forever).
        'n=0; while kill -0 "$1" 2>/dev/null; do /bin/sleep 0.5; n=$((n+1)); [ $n -gt 600 ] && exit 0; done',
        // Any failure puts the old app back (never leaves the user with no app) and leaves "<zip>.failed", so it isn't retried in a loop.
        // The zip is copied into a new folder only this user can open, next to the app (same disk, so the moves are atomic
        // renames). That copy is hashed and unpacked, so nothing outside the folder can change it in between. The hash, from the
        // signed list, is what proves it's ours; codesign only catches a damaged unpack (any ad-hoc signed app would pass it).
        // The old app is kept as "<app>.old-<pid>" until the new one has started once (main.js removes it then).
        // ok=2: the app was opened again meanwhile, so it stays as it is and the next close installs the update.
        'busy() { /bin/ps -axwwo comm= | /usr/bin/grep -qxF "$1/Contents/MacOS/BEAM Miner"; }',
        'umask 077; ok=0; t="$(/usr/bin/dirname "$3")/.beam-update-$$"; old="$3.old-$$"; /bin/rm -rf "$t"',
        '/bin/mkdir "$t" && umask 022 && /bin/cp "$2" "$t/app.zip" && [ "$(/usr/bin/shasum -a 256 "$t/app.zip" | /usr/bin/cut -d" " -f1)" = "$5" ] && /usr/bin/ditto -x -k "$t/app.zip" "$t/x" && [ -d "$t/x/BEAM Miner.app" ] && /usr/bin/codesign --verify --deep --strict "$t/x/BEAM Miner.app" 2>/dev/null && { ! busy "$3" || { ok=2; false; }; } && /bin/mv "$3" "$old" && { /bin/mv "$t/x/BEAM Miner.app" "$3" && ok=1 || { /bin/rm -rf "$3"; /bin/mv "$old" "$3"; }; }',
        'if [ $ok = 1 ]; then /bin/rm -f "$2"; /usr/bin/xattr -dr com.apple.quarantine "$3" 2>/dev/null; elif [ $ok = 0 ]; then /usr/bin/touch "$2.failed"; fi',
        '/bin/rm -rf "$t"',
        '[ "$4" = 1 ] && /usr/bin/open "$3"',
        'exit 0',
      ].join('\n');
      setTimeout(() => { installing = false; }, 310000).unref(); // the script gave up waiting: closing the app later tries again
      return ['/bin/sh', ['-c', script, 'beam-update', String(process.pid), readyFile, macBundle(), relaunch ? '1' : '0', readyHash]];
    } else if (kind === 'setup') {
      // electron-builder NSIS flags: silent in-place update; --force-run starts the app again afterwards.
      // Run from a new folder with an unpredictable name, checked again there, so the file can't be swapped by path in between.
      if (!relaunch && needsAdmin()) { installing = false; return false; }
      const exe = path.join(fs.mkdtempSync(path.join(path.dirname(readyFile), 'run-')), path.basename(readyFile));
      fs.copyFileSync(readyFile, exe);
      if (crypto.createHash('sha256').update(fs.readFileSync(exe)).digest('hex') !== readyHash) { fs.rmSync(path.dirname(exe), { recursive: true, force: true }); throw new Error('the file changed while it was copied.'); }
      return [exe, ['/S', '--updated', ...(relaunch ? ['--force-run'] : [])]];
    } else if (relaunch) {
      // ponytail: the old portable exe is left next to the new one for the user to delete; self-replacing a running exe needs a helper process.
      const target = path.join(process.env.PORTABLE_EXECUTABLE_DIR, path.basename(readyFile));
      if (target !== readyFile) fs.copyFileSync(readyFile, target);
      if (crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex') !== readyHash) { fs.rmSync(target, { force: true }); throw new Error('the file changed while it was copied.'); }
      return [target, []];
    }
    installing = false; // portable builds only update on an explicit restart
    return false;
  }

  /** The bundle can be swapped only from a normal, writable folder (not the read-only copy macOS runs from Downloads or a disk image). */
  function macCanReplace() {
    const b = macBundle();
    if (!b.endsWith('.app') || b.includes('/AppTranslocation/') || b.startsWith('/Volumes/')) return false;
    try { fs.accessSync(path.dirname(b), fs.constants.W_OK); fs.accessSync(b, fs.constants.W_OK); return true; } catch { return false; }
  }

  return {
    check,
    status: () => state,
    /** "Restart and update" button. */
    async install() { if (!await installAside()) throw new Error(state.status === 'error' ? state.message : 'No verified update is ready.'); app.quit(); },
    /** True if only the user can start this install (Windows will ask for an administrator). */
    needsAdmin,
    /** Called as the app quits: a verified update installs silently, so the next launch is the new version. */
    installOnQuit: installNow,
  };
}

module.exports = { createUpdater, startInWorker, isNewer, parseSums, latestInSums, verifySignature, signedVersion, assetName, REPO, RELEASE_PUBLIC_KEY };
