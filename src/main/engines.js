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

// From https://github.com/xmrig/xmrig/releases/download/v6.27.0/SHA256SUMS
const XMRIG_BUILDS = {
  'win32-x64': { file: 'xmrig-6.27.0-windows-x64.zip', sha256: '9511d0a00da3e7474e81bd7fb12ad58a8c95853cbd51fdc198fd2a05b6b74f34', exe: 'xmrig.exe', exeSha256: 'b4cb89df0aaa03aea57a4d91359c6a2ce6034b9ecc0c8d36f381e79d9b2b435c' },
  // macOS: Apple Silicon runs RandomX well (hardware AES, big caches); Intel Macs use the x64 build.
  'darwin-arm64': { file: 'xmrig-6.27.0-macos-arm64.tar.gz', sha256: '6afd4500344fbf1c69040223ebd084a2c35f72e4a9ce62a640bb8a56d07b8425', exe: 'xmrig', exeSha256: '241975a4f46bc6d4b7cf66c646142fcf5774eab0bb1a90f541cccc09d0bbc0ba' },
  'darwin-x64': { file: 'xmrig-6.27.0-macos-x64.tar.gz', sha256: 'fc1bc58d9dbf45132e074c4be5d6ed6ddc4e2db640fa3641778961b3c660cfe7', exe: 'xmrig', exeSha256: 'e6b11ba9880b65746e308a3d5e55e22a6b05859be04de5794c4539ea62e54ee2' },
};
function xmrigFor(platform = process.platform, arch = process.arch) {
  const b = XMRIG_BUILDS[`${platform}-${arch}`] ?? XMRIG_BUILDS['win32-x64'];
  return {
    id: 'xmrig', name: 'XMRig', version: '6.27.0', license: 'GPL-3.0',
    fee: '1% minimum donation to the XMRig developers, built into their official binaries',
    url: `https://github.com/xmrig/xmrig/releases/download/v6.27.0/${b.file}`,
    sha256: b.sha256, exeSha256: b.exeSha256,
    exe: path.join('xmrig-6.27.0', b.exe),
  };
}
const XMRIG = xmrigFor();
const IS_MAC = process.platform === 'darwin';

// NVIDIA GPU support: XMRig's official CUDA plugin (a DLL that xmrig.exe loads). CUDA 12.9 build needs driver 576+.
// Closed-source but widely used multi-algorithm miner; used for GPU algorithms XMRig lacks (evrprogpow, meowpow, yescrypt).
// Not wired into mining yet: its options and API must be checked on a real run first.
const SRBMINER = {
  id: 'srbminer',
  name: 'SRBMiner-MULTI',
  version: '3.9.8',
  license: 'Proprietary freeware (closed source)',
  fee: '0.85% built in for the algorithms BEAM Miner uses',
  url: 'https://github.com/doktor83/SRBMiner-Multi/releases/download/3.9.8/SRBMiner-Multi-3-9-8-win64.zip',
  // GitHub's asset digest for that file, and matched by a download on 2026-12-17
  sha256: 'b42bc2312d3d1070097e8690087026bebb434feb0258e02abc08938bef5e2aab',
  exe: 'SRBMiner-Multi-3-9-8\\SRBMiner-MULTI.exe',
  exeSha256: '6983ab80549bf9ebdd807a91201fa1edfe2acfefc2119e1df5af9b4a0470bb30',
};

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
  exeSha256: 'af747282bf8a68dbd5d4b5db4fafbba61d0a418e27d62090844f36d039bef1f0',
};

const sha256File = file => new Promise((resolve, reject) => {
  const h = crypto.createHash('sha256');
  fs.createReadStream(file).on('data', d => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
});

const sha256Sync = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
// Files Windows or macOS will load or run: a planted DLL beside the engine is as bad as a swapped engine.
const RUNNABLE = /\.(exe|dll|sys|com|bat|cmd|ps1|vbs|js|msi|scr|cpl|ocx|dylib|so|sh)$/i;
/** Relative paths of every runnable file under dir (on a Mac also anything marked executable). */
function runnableFiles(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = path.join(rel, e.name);
    if (e.isDirectory()) out.push(...runnableFiles(dir, r));
    else if (RUNNABLE.test(e.name) || (IS_MAC && (fs.statSync(path.join(dir, r)).mode & 0o111)) || e.isSymbolicLink()) out.push(r);
  }
  return out;
}

function createEngines(baseDir, engine = XMRIG) {
  const dir = path.join(baseDir, 'engines', engine.id, engine.version);
  const exePath = path.join(dir, engine.exe);
  const pinFile = path.join(dir, 'installed.json'); // hash of xmrig.exe recorded right after verified extraction
  let busy = false;
  let blocked = false; // antivirus removed or locked the files during the last install
  const BLOCKED = IS_MAC ? 'Something removed XMRig right after it was installed (most likely antivirus software). Allow the engine folder in it, then install again.' : 'Windows Security blocked XMRig. It flags every crypto miner (often as "Trojan:Win64/...Miner"), including this official, hash-verified build. Allow the engine folder below, then install again.';

  async function status() {
    const base = { name: engine.name, version: engine.version, license: engine.license, fee: engine.fee, dir };
    if (!fs.existsSync(pinFile)) return blocked ? { ...base, state: 'blocked', message: BLOCKED } : { ...base, state: 'not-installed' };
    if (!fs.existsSync(exePath)) return { ...base, state: 'removed', message: `${path.basename(exePath)} is gone. Antivirus most likely quarantined it.` };
    // The expected hash is built into the app (taken from the official archive), not read from a file another program could rewrite.
    if (await sha256File(exePath) !== engine.exeSha256) return { ...base, state: 'tampered', message: `${path.basename(exePath)} changed since it was verified. Reinstall it.` };
    let pin = null;
    try { pin = JSON.parse(fs.readFileSync(pinFile, 'utf8')); } catch { /* unreadable: install again */ }
    if (!pin?.files) return { ...base, state: 'outdated', message: `Checking ${engine.name}'s files once more (installs from before 0.6.5 didn't record them).` };
    return { ...base, state: 'ready', exePath };
  }

  async function install() {
    if (busy) throw new Error('Install already running.');
    busy = true;
    try {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* a quarantined file can stay locked; overwrite below */ }
      fs.mkdirSync(dir, { recursive: true });
      blocked = false;
      const zip = path.join(dir, IS_MAC ? 'download.tar.gz' : 'download.zip');
      const res = await net.request(engine.url, { purpose: `Download ${engine.name} ${engine.version}`, timeoutMs: 10 * 60 * 1000 });
      if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
      await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(zip));
      if (await sha256File(zip) !== engine.sha256) {
        fs.rmSync(dir, { recursive: true, force: true });
        throw new Error('The download does not match XMRig\'s published SHA-256. It was deleted and nothing was installed.');
      }
      try {
        // Windows 10/11 and macOS both ship bsdtar, which extracts zip and tar.gz files.
        const tar = IS_MAC ? '/usr/bin/tar' : path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
        await promisify(execFile)(tar, ['-xf', zip, '-C', dir], { windowsHide: true });
        if (IS_MAC && fs.existsSync(exePath)) fs.chmodSync(exePath, 0o755);
        fs.rmSync(zip, { force: true });
        await new Promise(r => setTimeout(r, 1500)); // give real-time antivirus a moment to act, so we report it honestly
      } catch { /* antivirus locked or removed the archive */ }
      blocked = !fs.existsSync(exePath);
      if (blocked) return status();
      // Every runnable file in the verified archive, so a DLL added or changed later is caught before each launch.
      const files = Object.fromEntries(runnableFiles(dir).map(r => [r.split(path.sep).join('/'), sha256Sync(path.join(dir, r))]));
      fs.writeFileSync(pinFile, JSON.stringify({ version: engine.version, exeSha256: await sha256File(exePath), files, installedAt: new Date().toISOString() }));
      return status();
    } finally {
      busy = false;
    }
  }

  /** Opens an elevated PowerShell (Windows shows a UAC prompt the user must approve) that excludes only this engine folder from Defender. */
  function requestDefenderExclusion() {
    if (process.platform !== 'win32') return null;
    const folder = path.join(baseDir, 'engines'); // all engines and their future versions
    // PowerShell ends a '...' string at ASCII ' and at the curly quotes U+2018-U+201B, so all of them are doubled.
    const inner = `Add-MpPreference -ExclusionPath '${folder.replace(/['\u2018-\u201B]/g, q => q + q)}'`;
    const encoded = Buffer.from(inner, 'utf16le').toString('base64');
    spawn('powershell.exe', ['-NoProfile', '-Command', `Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile','-EncodedCommand','${encoded}'`], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
    return folder;
  }

  /**
   * Right before a launch: the engine still matches the hash built into this app, and every runnable file beside it is one
   * that came out of the verified archive, unchanged. Throws otherwise.
   * shortcut: the file list sits in installed.json, which another program running as this user could rewrite along with a DLL;
   * such a program can already do anything this user can.
   */
  function verifySync() {
    if (!fs.existsSync(exePath) || sha256Sync(exePath) !== engine.exeSha256) throw new Error(`${engine.name} changed since it was verified. Press Start again to reinstall it.`);
    const files = JSON.parse(fs.readFileSync(pinFile, 'utf8')).files;
    if (!files) throw new Error(`${engine.name} needs a one-time check. Press Start again.`);
    for (const r of runnableFiles(dir)) {
      const k = r.split(path.sep).join('/');
      if (files[k] !== sha256Sync(path.join(dir, r))) throw new Error(`${engine.name}: ${k} was added or changed after install, so it won't run. Press Start again to reinstall it.`);
    }
    return true;
  }

  return { status, install, requestDefenderExclusion, dir, verifySync };
}

// ---- Huge pages (Windows "Lock pages in memory") ----
const WHOAMI = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'whoami.exe');
// RandomX runs ~50-60% faster with large pages. Windows only allows them for accounts that hold
// SeLockMemoryPrivilege, which needs an admin to grant it once and a sign-out/in to take effect.

/** 'active' (in this session's token), 'signout' (granted, takes effect after signing out and in), or 'missing'. */
function hugePagesStatus(markerFile) {
  if (process.platform !== 'win32') return 'unsupported'; // macOS gives normal apps no large pages; XMRig runs without them
  try {
    const out = require('node:child_process').execFileSync(WHOAMI, ['/priv'], { encoding: 'utf8', windowsHide: true });
    if (/SeLockMemoryPrivilege/.test(out)) return 'active';
  } catch { /* fall through */ }
  return fs.existsSync(markerFile) ? 'signout' : 'missing';
}

/**
 * Grants "Lock pages in memory" to this Windows account only, through an admin prompt the user approves.
 * Resolves 'granted', 'cancelled' (prompt declined) or 'failed'. Writes markerFile on success.
 */
function requestHugePages(markerFile) {
  if (process.platform !== 'win32') return Promise.resolve('failed');
  const csv = require('node:child_process').execFileSync(WHOAMI, ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true });
  const sid = csv.trim().split(',').pop().replace(/"/g, '');
  if (!/^S-1-[\d-]+$/.test(sid)) throw new Error('Could not read your Windows account ID.');
  const script = [
    // Admin-only Windows temp folder with a random name: a file in the user's %TEMP% could be swapped while the elevated script reads it.
    `$sid='${sid}'; $n=[guid]::NewGuid().ToString(); $f=Join-Path $env:windir "Temp\\beam-lpm-$n.inf"; $db=Join-Path $env:windir "Temp\\beam-lpm-$n.sdb"`,
    'secedit /export /cfg $f /areas USER_RIGHTS | Out-Null',
    '$c = Get-Content $f',
    "$line = $c | Where-Object { $_ -like 'SeLockMemoryPrivilege*' }",
    "if ($line) { if ($line -notmatch [regex]::Escape($sid)) { $c = $c -replace '^(SeLockMemoryPrivilege = .*)$', ('$1,*' + $sid) } }",
    "else { $c = $c -replace '^\\[Privilege Rights\\]$', (\"[Privilege Rights]`r`nSeLockMemoryPrivilege = *\" + $sid) }",
    'Set-Content $f $c -Encoding Unicode',
    'secedit /configure /db $db /cfg $f /areas USER_RIGHTS | Out-Null',
    '$ok = $LASTEXITCODE -eq 0',
    'Remove-Item $f, $db -ErrorAction SilentlyContinue',
    'if ($ok) { exit 0 } else { exit 3 }',
  ].join('\n');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  // -Wait -PassThru so the app learns whether the prompt was approved; a declined prompt throws in Start-Process.
  const outer = `try { $p = Start-Process powershell -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile','-EncodedCommand','${encoded}'; exit $p.ExitCode } catch { exit 2 }`;
  return new Promise(resolve => {
    const child = spawn('powershell.exe', ['-NoProfile', '-Command', outer], { windowsHide: true, stdio: 'ignore' });
    child.on('error', () => resolve('failed'));
    child.on('exit', code => {
      if (code === 0) { fs.writeFileSync(markerFile, new Date().toISOString()); resolve('granted'); }
      else resolve(code === 2 ? 'cancelled' : 'failed');
    });
  });
}

module.exports = { createEngines, XMRIG, xmrigFor, XMRIG_CUDA, SRBMINER, sha256File, hugePagesStatus, requestHugePages };
