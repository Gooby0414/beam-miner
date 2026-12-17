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

const assetName = (kind, version) => `BEAM-Miner-${version}-${kind}.exe`;

function installKind(app) {
  if (process.env.PORTABLE_EXECUTABLE_DIR) return 'portable';
  return app.isPackaged ? 'setup' : 'source';
}

function createUpdater(app, currentVersion) {
  const kind = installKind(app);
  let state = { status: 'idle', kind, currentVersion };
  let readyFile = null;
  const set = patch => { state = { ...state, ...patch, checkedAt: patch.status === 'checking' ? state.checkedAt : new Date().toISOString() }; };

  async function text(url, purpose) {
    const res = await net.request(url, { purpose });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${path.basename(new URL(url).pathname)}`);
    return res.text();
  }

  async function check() {
    if (['checking', 'downloading'].includes(state.status)) return state;
    set({ status: 'checking', message: 'Checking GitHub for a new release…' });
    try {
      const res = await net.request(`https://api.github.com/repos/${REPO}/releases/latest`,
        { purpose: 'Update check', accept: 'application/vnd.github+json' });
      if (res.status === 404) { set({ status: 'up-to-date', message: 'No releases published yet.' }); return state; }
      if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status}`);
      const rel = await res.json();
      const latest = String(rel.tag_name || '').replace(/^v/, '');
      if (!isNewer(latest, currentVersion)) { set({ status: 'up-to-date', latest, message: `You have the latest version (${currentVersion}).` }); return state; }
      if (kind === 'source') { set({ status: 'available', latest, message: `Version ${latest} is out. You are running from source: use git pull.` }); return state; }

      const find = name => rel.assets?.find(a => a.name === name)?.browser_download_url;
      const exe = assetName(kind, latest);
      const [sumsUrl, sigUrl, exeUrl] = [find('SHA256SUMS.txt'), find('SHA256SUMS.txt.sig'), find(exe)];
      if (!sumsUrl || !sigUrl) throw new Error('This release is not signed, so it will not be installed.');
      if (!exeUrl) throw new Error(`This release has no ${exe}.`);

      const sums = await text(sumsUrl, 'Update checksums');
      const sig = await text(sigUrl, 'Update signature');
      if (!verifySignature(sums, sig)) throw new Error('The release signature is invalid. The update was refused.');
      const expected = parseSums(sums).get(exe);
      if (!expected) throw new Error(`${exe} is not in the signed checksum list.`);

      set({ status: 'downloading', latest, message: `Downloading ${latest}…` });
      const dir = path.join(os.tmpdir(), 'beam-miner-update');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, exe);
      const dl = await net.request(exeUrl, { purpose: 'Update download', timeoutMs: 15 * 60 * 1000 });
      if (!dl.ok) throw new Error(`Download failed: HTTP ${dl.status}`);
      const hash = crypto.createHash('sha256');
      const body = Readable.fromWeb(dl.body);
      body.on('data', chunk => hash.update(chunk));
      await pipeline(body, fs.createWriteStream(file));
      if (hash.digest('hex') !== expected) {
        fs.rmSync(file, { force: true });
        throw new Error('The downloaded file does not match the signed checksum. It was deleted.');
      }
      readyFile = file;
      set({ status: 'ready', latest, message: `Version ${latest} is downloaded and verified.` });
    } catch (err) {
      set({ status: 'error', message: err.message });
    }
    return state;
  }

  function install() {
    if (state.status !== 'ready' || !readyFile) throw new Error('No verified update is ready.');
    if (kind === 'setup') {
      // electron-builder NSIS flags: silent update in place, then start the app again.
      spawn(readyFile, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore' }).unref();
    } else {
      // ponytail: the old portable exe is left next to the new one for the user to delete; self-replacing a running exe needs a helper process.
      const target = path.join(process.env.PORTABLE_EXECUTABLE_DIR, path.basename(readyFile));
      fs.copyFileSync(readyFile, target);
      spawn(target, [], { detached: true, stdio: 'ignore' }).unref();
    }
    app.quit();
  }

  return { check, install, status: () => state };
}

module.exports = { createUpdater, isNewer, parseSums, verifySignature, assetName, REPO, RELEASE_PUBLIC_KEY };
