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

function verifySignature(text, sigBase64, publicKeyPem = RELEASE_PUBLIC_KEY) {
  try {
    return crypto.verify(null, Buffer.from(text, 'utf8'), publicKeyPem, Buffer.from(sigBase64.trim(), 'base64'));
  } catch {
    return false;
  }
}

// macOS builds ship as a zip per chip (arm64 = Apple Silicon, x64 = Intel), from the rolling "mac-beta" release.
const MAC_TAG = 'mac-beta';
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
 * @param {string|null} localFolder  Developer channel: a build output folder on this PC (e.g. the repo's dist/).
 *   Builds there must carry the same Ed25519-signed SHA256SUMS as GitHub releases; nothing unsigned installs.
 */
function createUpdater(app, currentVersion, { localFolder = null } = {}) {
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
    if (kind === 'mac') return fromMacBeta();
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
        const dl = await net.request(exeUrl, { purpose: 'Update download', timeoutMs: 15 * 60 * 1000 });
        if (!dl.ok) throw new Error(`Download failed: HTTP ${dl.status}`);
        return save(Readable.fromWeb(dl.body), file);
      },
    };
  }

  // macOS: one rolling pre-release; the version is read from the zip names in its signed checksum list.
  async function fromMacBeta() {
    const res = await net.request(`https://api.github.com/repos/${REPO}/releases/tags/${MAC_TAG}`,
      { purpose: 'Update check', accept: 'application/vnd.github+json' });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status}`);
    const rel = await res.json();
    const find = name => rel.assets?.find(a => a.name === name)?.browser_download_url;
    const [sumsUrl, sigUrl] = [find('SHA256SUMS.txt'), find('SHA256SUMS.txt.sig')];
    if (!sumsUrl || !sigUrl) throw new Error('This release is not signed, so it will not be installed.');
    const sums = await text(sumsUrl, 'Update checksums');
    const latest = latestInSums(sums, 'mac');
    if (!latest) return null;
    if (!isNewer(latest, currentVersion)) return { latest };
    const zipUrl = find(assetName('mac', latest));
    if (!zipUrl) throw new Error(`This release has no ${assetName('mac', latest)}.`);
    return {
      latest, sums, sig: await text(sigUrl, 'Update signature'),
      async fetch(file) {
        const dl = await net.request(zipUrl, { purpose: 'Update download', timeoutMs: 15 * 60 * 1000 });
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

  async function check() {
    if (['checking', 'downloading', 'ready'].includes(state.status)) return state;
    set({ status: 'checking', message: localFolder ? 'Checking the local build folder…' : 'Checking GitHub for a new release…' });
    try {
      const rel = localFolder ? await fromFolder() : await fromGitHub();
      if (!rel) { set({ status: 'up-to-date', message: localFolder ? 'No signed builds in the local folder yet.' : 'No releases published yet.' }); return state; }
      const { latest } = rel;
      if (!isNewer(latest, currentVersion)) { set({ status: 'up-to-date', latest, message: `You have the latest version (${currentVersion}).` }); return state; }
      if (kind === 'source') { set({ status: 'available', latest, message: `Version ${latest} is out. You are running from source: use git pull.` }); return state; }
      if (kind === 'mac' && !macCanReplace()) { set({ status: 'available', latest, message: `Version ${latest} is out. Move BEAM Miner into Applications (or run the install command again) so it can update itself.` }); return state; }

      if (!verifySignature(rel.sums, rel.sig)) throw new Error('The update signature is invalid. The update was refused.');
      const exe = assetName(kind, latest);
      const expected = parseSums(rel.sums).get(exe);
      if (!expected) throw new Error(`${exe} is not in the signed checksum list.`);

      set({ status: 'downloading', latest, message: `Getting ${latest}…` });
      const dir = path.join(app.getPath('userData'), 'updates'); // not the shared temp folder
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, exe);
      if (await rel.fetch(file) !== expected) {
        fs.rmSync(file, { force: true });
        throw new Error('The update file does not match the signed checksum. It was deleted.');
      }
      readyFile = file; readyHash = expected;
      set({ status: 'ready', latest, message: `Version ${latest} is verified. It installs when you close BEAM Miner, or restart now.` });
    } catch (err) {
      set({ status: 'error', message: err.message });
    }
    return state;
  }

  function launchInstaller(relaunch) {
    if (installing || state.status !== 'ready' || !readyFile) return false;
    // Check the file again right before running it: it may have been changed on disk since it was verified.
    let now = null;
    try { now = crypto.createHash('sha256').update(fs.readFileSync(readyFile)).digest('hex'); } catch { /* missing */ }
    if (now !== readyHash) { fs.rmSync(readyFile, { force: true }); readyFile = null; set({ status: 'error', message: 'The downloaded update changed after it was checked, so it was deleted. It will download again.' }); return false; }
    installing = true;
    if (kind === 'mac') {
      // A small shell script waits for this app to exit, swaps in the verified bundle, and reopens it if asked.
      // Paths go in as arguments ($1..$4), never pasted into the script text.
      const script = [
        'while kill -0 "$1" 2>/dev/null; do sleep 0.5; done',
        't="$(mktemp -d)" && /usr/bin/ditto -x -k "$2" "$t" && [ -d "$t/BEAM Miner.app" ] || exit 1',
        'rm -rf "$3.old" && mv "$3" "$3.old" && mv "$t/BEAM Miner.app" "$3" && rm -rf "$3.old" "$t" "$2"',
        '/usr/bin/xattr -dr com.apple.quarantine "$3" 2>/dev/null',
        '[ "$4" = 1 ] && /usr/bin/open "$3"',
        'exit 0',
      ].join('\n');
      spawn('/bin/sh', ['-c', script, 'beam-update', String(process.pid), readyFile, macBundle(), relaunch ? '1' : '0'], { detached: true, stdio: 'ignore' }).unref();
    } else if (kind === 'setup') {
      // electron-builder NSIS flags: silent in-place update; --force-run starts the app again afterwards.
      spawn(readyFile, ['/S', '--updated', ...(relaunch ? ['--force-run'] : [])], { detached: true, stdio: 'ignore' }).unref();
    } else if (relaunch) {
      // ponytail: the old portable exe is left next to the new one for the user to delete; self-replacing a running exe needs a helper process.
      const target = path.join(process.env.PORTABLE_EXECUTABLE_DIR, path.basename(readyFile));
      fs.copyFileSync(readyFile, target);
      spawn(target, [], { detached: true, stdio: 'ignore' }).unref();
    } else {
      installing = false; // portable builds only update on an explicit restart
      return false;
    }
    return true;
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
    install() { if (!launchInstaller(true)) throw new Error('No verified update is ready.'); app.quit(); },
    /** Called as the app quits: a verified update installs silently, so the next launch is the new version. */
    installOnQuit: () => launchInstaller(false),
  };
}

module.exports = { createUpdater, isNewer, parseSums, latestInSums, verifySignature, assetName, REPO, MAC_TAG, RELEASE_PUBLIC_KEY };
