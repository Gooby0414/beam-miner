// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 BEAM
//
// Mining engines are downloaded on demand, never bundled. Each one is pinned here:
// official URL + SHA-256 copied from the publisher's own SHA256SUMS. A file that doesn't
// match is deleted and never extracted. Changing a pin is a reviewed code change.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const net = require('./net');

const XMRIG = {
  id: 'xmrig',
  name: 'XMRig',
  version: '6.27.0',
  license: 'GPL-3.0',
  fee: '1% minimum donation to the XMRig developers, built into their official binaries',
  url: 'https://github.com/xmrig/xmrig/releases/download/v6.27.0/xmrig-6.27.0-windows-x64.zip',
  // From https://github.com/xmrig/xmrig/releases/download/v6.27.0/SHA256SUMS
  sha256: '9511d0a00da3e7474e81bd7fb12ad58a8c95853cbd51fdc198fd2a05b6b74f34',
  exe: path.join('xmrig-6.27.0', 'xmrig.exe'),
};

// NVIDIA GPU support: XMRig's official CUDA plugin (a DLL that xmrig.exe loads). CUDA 12.9 build needs driver 576+.
const XMRIG_CUDA = {
  id: 'xmrig-cuda',
  name: 'XMRig CUDA plugin',
  version: '6.22.1',
  license: 'GPL-3.0',
  fee: 'None of its own (the XMRig 1% donation covers GPU mining too)',
  url: 'https://github.com/xmrig/xmrig-cuda/releases/download/v6.22.1/xmrig-cuda-6.22.1-cuda12_9-win64.zip',
  // From https://github.com/xmrig/xmrig-cuda/releases/download/v6.22.1/SHA256SUMS
  sha256: 'bc7a2fcee616b310c91d07f285a6a9f2d80257b365a339fe2f80bbf3da5567bd',
  exe: path.join('xmrig-cuda-6.22.1', 'xmrig-cuda.dll'),
};

const sha256File = file => new Promise((resolve, reject) => {
  const h = crypto.createHash('sha256');
  fs.createReadStream(file).on('data', d => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
});

function createEngines(baseDir, engine = XMRIG) {
  const dir = path.join(baseDir, 'engines', engine.id, engine.version);
  const exePath = path.join(dir, engine.exe);
  const pinFile = path.join(dir, 'installed.json'); // hash of xmrig.exe recorded right after verified extraction
  let busy = false;
  let blocked = false; // antivirus removed or locked the files during the last install
  const BLOCKED = 'Windows Security blocked XMRig. It flags every crypto miner (often as "Trojan:Win64/...Miner"), including this official, hash-verified build. Allow the engine folder below, then install again.';

  async function status() {
    const base = { name: engine.name, version: engine.version, license: engine.license, fee: engine.fee, dir };
    if (!fs.existsSync(pinFile)) return blocked ? { ...base, state: 'blocked', message: BLOCKED } : { ...base, state: 'not-installed' };
    if (!fs.existsSync(exePath)) return { ...base, state: 'removed', message: 'xmrig.exe is gone. Windows Security (or another antivirus) most likely quarantined it.' };
    const { exeSha256 } = JSON.parse(fs.readFileSync(pinFile, 'utf8'));
    if (await sha256File(exePath) !== exeSha256) return { ...base, state: 'tampered', message: 'xmrig.exe changed since it was verified. Reinstall it.' };
    return { ...base, state: 'ready', exePath };
  }

  async function install() {
    if (busy) throw new Error('Install already running.');
    busy = true;
    try {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* a quarantined file can stay locked; overwrite below */ }
      fs.mkdirSync(dir, { recursive: true });
      blocked = false;
      const zip = path.join(dir, 'download.zip');
      const res = await net.request(engine.url, { purpose: `Download ${engine.name} ${engine.version}`, timeoutMs: 10 * 60 * 1000 });
      if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
      await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(zip));
      if (await sha256File(zip) !== engine.sha256) {
        fs.rmSync(dir, { recursive: true, force: true });
        throw new Error('The download does not match XMRig\'s published SHA-256. It was deleted and nothing was installed.');
      }
      try {
        // Windows 10/11 ship bsdtar, which extracts zip files.
        await promisify(execFile)(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', dir], { windowsHide: true });
        fs.rmSync(zip, { force: true });
        await new Promise(r => setTimeout(r, 1500)); // give real-time antivirus a moment to act, so we report it honestly
      } catch { /* antivirus locked or removed the archive */ }
      blocked = !fs.existsSync(exePath);
      if (blocked) return status();
      fs.writeFileSync(pinFile, JSON.stringify({ version: engine.version, exeSha256: await sha256File(exePath), installedAt: new Date().toISOString() }));
      return status();
    } finally {
      busy = false;
    }
  }

  /** Opens an elevated PowerShell (Windows shows a UAC prompt the user must approve) that excludes only this engine folder from Defender. */
  function requestDefenderExclusion() {
    const folder = path.join(baseDir, 'engines'); // all engines and their future versions
    const inner = `Add-MpPreference -ExclusionPath '${folder.replace(/'/g, "''")}'`;
    const encoded = Buffer.from(inner, 'utf16le').toString('base64');
    spawn('powershell.exe', ['-NoProfile', '-Command', `Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile','-EncodedCommand','${encoded}'`], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
    return folder;
  }

  return { status, install, requestDefenderExclusion, dir };
}

module.exports = { createEngines, XMRIG, XMRIG_CUDA, sha256File };
