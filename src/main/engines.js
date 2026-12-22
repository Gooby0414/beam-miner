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
const FILES = require('./engine-files');
const { sys32, POWERSHELL } = require('./sysdir');

// From https://github.com/xmrig/xmrig/releases/download/v6.27.0/SHA256SUMS
const XMRIG_BUILDS = {
  'win32-x64': { file: 'xmrig-6.27.0-windows-x64.zip', sha256: '9511d0a00da3e7474e81bd7fb12ad58a8c95853cbd51fdc198fd2a05b6b74f34', exe: 'xmrig.exe', exeSha256: 'b4cb89df0aaa03aea57a4d91359c6a2ce6034b9ecc0c8d36f381e79d9b2b435c' },
  // macOS: Apple Silicon runs RandomX well (hardware AES, big caches); Intel Macs use the x64 build.
  'darwin-arm64': { file: 'xmrig-6.27.0-macos-arm64.tar.gz', sha256: '6afd4500344fbf1c69040223ebd084a2c35f72e4a9ce62a640bb8a56d07b8425', exe: 'xmrig', exeSha256: '241975a4f46bc6d4b7cf66c646142fcf5774eab0bb1a90f541cccc09d0bbc0ba' },
  'darwin-x64': { file: 'xmrig-6.27.0-macos-x64.tar.gz', sha256: 'fc1bc58d9dbf45132e074c4be5d6ed6ddc4e2db640fa3641778961b3c660cfe7', exe: 'xmrig', exeSha256: 'e6b11ba9880b65746e308a3d5e55e22a6b05859be04de5794c4539ea62e54ee2' },
};
function xmrigFor(platform = process.platform, arch = process.arch) {
  const build = XMRIG_BUILDS[`${platform}-${arch}`] ? `${platform}-${arch}` : 'win32-x64', b = XMRIG_BUILDS[build];
  return {
    id: 'xmrig', name: 'XMRig', version: '6.27.0', license: 'GPL-3.0',
    fee: '1% minimum donation to the XMRig developers, built into their official binaries',
    url: `https://github.com/xmrig/xmrig/releases/download/v6.27.0/${b.file}`,
    sha256: b.sha256, exeSha256: b.exeSha256,
    exe: path.join('xmrig-6.27.0', b.exe),
    files: FILES[build],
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
  files: FILES.srbminer,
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
  files: FILES.cuda,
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

// First line of every script that runs as administrator: the environment comes from the user's account, so tools and modules are
// looked up only in Windows' own folder (asked from Windows, not from a variable).
const ELEVATED = "$sys=[Environment]::SystemDirectory; $env:PSModulePath=$sys+'\\WindowsPowerShell\\v1.0\\Modules'; $env:Path=$sys";

function createEngines(baseDir, engine = XMRIG) {
  const dir = path.join(baseDir, 'engines', engine.id, engine.version);
  const exePath = path.join(dir, engine.exe);
  const pinFile = path.join(dir, 'installed.json'); // marks a finished install; the hashes themselves are built into the app
  let busy = false;
  let blocked = false; // antivirus removed or locked the files during the last install
  const BLOCKED = IS_MAC ? 'Something removed XMRig right after it was installed (most likely antivirus software). Allow the engine folder in it, then install again.' : 'Windows Security blocked XMRig. It flags every crypto miner (often as "Trojan:Win64/...Miner"), including this official, hash-verified build. Allow the engine folder below, then install again.';

  /** First file that isn't from the official archive (names and their hashes, same order), or null. Missing extras are fine: antivirus often removes some. */
  const strange = (names, hashes) => { const i = names.findIndex((n, k) => engine.files[n.split(path.sep).join('/')] !== hashes[k]); return i < 0 ? null : names[i]; };

  async function status() {
    const base = { name: engine.name, version: engine.version, license: engine.license, fee: engine.fee, dir };
    if (!fs.existsSync(pinFile)) return blocked ? { ...base, state: 'blocked', message: BLOCKED } : { ...base, state: 'not-installed' };
    if (!fs.existsSync(exePath)) return { ...base, state: 'removed', message: `${path.basename(exePath)} is gone. Antivirus most likely quarantined it.` };
    // Every runnable file must be one from the official archive, by hashes built into the app: a planted DLL can't vouch for itself.
    try {
      const names = runnableFiles(dir);
      const wrong = strange(names, await Promise.all(names.map(n => sha256File(path.join(dir, n)))));
      if (wrong) return { ...base, state: 'tampered', message: `${wrong} was added or changed since it was verified. Reinstall it.` };
    } catch (err) { return { ...base, state: 'tampered', message: `Couldn't check ${engine.name}'s files (${err.code ?? err.message}). Reinstall it.` }; }
    return { ...base, state: 'ready', exePath };
  }

  async function install() {
    if (busy) throw new Error('Install already running.');
    busy = true;
    const work = `${dir}.new-${crypto.randomBytes(6).toString('hex')}`; // a fresh folder: nothing left over or planted ends up in the install
    try {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* reported below */ }
      if (fs.existsSync(dir)) throw new Error(`Couldn't replace the old ${engine.name} files: something still has them open. Stop mining (or restart the computer) and try again.`);
      fs.mkdirSync(work, { recursive: true });
      blocked = false;
      const zip = path.join(work, IS_MAC ? 'download.tar.gz' : 'download.zip');
      const res = await net.request(engine.url, { purpose: `Download ${engine.name} ${engine.version}`, stallMs: 60000 });
      if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
      await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(zip));
      if (await sha256File(zip) !== engine.sha256) throw new Error(`The download does not match ${engine.name}'s published SHA-256. It was deleted and nothing was installed.`);
      let failed = null;
      try {
        // Windows 10/11 and macOS both ship bsdtar, which extracts zip and tar.gz files. Run inside the folder with a bare file
        // name: Windows' tar can't open a path with letters outside this PC's code page (a user name like "Łukasz").
        await promisify(execFile)(IS_MAC ? '/usr/bin/tar' : sys32('tar.exe'), ['-xf', path.basename(zip)], { cwd: work, windowsHide: true });
        if (IS_MAC) fs.chmodSync(path.join(work, engine.exe), 0o755);
        fs.rmSync(zip, { force: true });
        await new Promise(r => setTimeout(r, 1500)); // give real-time antivirus a moment to act, so we report it honestly
      } catch (err) { failed = err; } // antivirus locked or removed something, or unpacking really failed
      const why = String(failed?.stderr || failed?.message || '').trim().split('\n').pop();
      if (failed && fs.existsSync(zip) && !/virus|unwanted|denied|permi/i.test(why)) throw new Error(`Couldn't unpack ${engine.name}: ${why}`);
      blocked = !fs.existsSync(path.join(work, engine.exe));
      if (blocked) return status();
      fs.writeFileSync(path.join(work, 'installed.json'), JSON.stringify({ version: engine.version, installedAt: new Date().toISOString() }));
      for (let i = 0; ; i++) { // antivirus may still be scanning a file in it
        try { fs.renameSync(work, dir); break; } catch (err) { if (i === 10) throw err; await new Promise(r => setTimeout(r, 500)); }
      }
      return status();
    } finally {
      busy = false;
      try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* locked by antivirus */ }
    }
  }

  /** Opens an elevated PowerShell (Windows shows a UAC prompt the user must approve) that excludes only this engine folder from Defender. */
  function requestDefenderExclusion() {
    if (process.platform !== 'win32') return null;
    const folder = path.join(baseDir, 'engines'); // all engines and their future versions
    // PowerShell ends a '...' string at ASCII ' and at the curly quotes U+2018-U+201B, so all of them are doubled.
    const inner = `${ELEVATED}; Add-MpPreference -ExclusionPath '${folder.replace(/['\u2018-\u201B]/g, q => q + q)}'`;
    const encoded = Buffer.from(inner, 'utf16le').toString('base64');
    spawn(POWERSHELL, ['-NoProfile', '-Command', `Start-Process '${POWERSHELL}' -Verb RunAs -ArgumentList '-NoProfile','-EncodedCommand','${encoded}'`], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
    return folder;
  }

  /** Right before a launch (and again just after it): every runnable file is one from the official archive. Throws otherwise. */
  function verifySync() {
    let wrong;
    try {
      if (!fs.existsSync(exePath)) throw new Error('missing');
      const names = runnableFiles(dir);
      wrong = strange(names, names.map(n => sha256Sync(path.join(dir, n))));
      if (!wrong && runnableFiles(dir).join('|') !== names.join('|')) wrong = 'a file'; // appeared while hashing
    } catch { throw new Error(`${engine.name}'s files couldn't be checked. Press Start again to reinstall it.`); }
    if (wrong) throw new Error(`${engine.name}: ${wrong} was added or changed after install, so it won't run. Press Start again to reinstall it.`);
    return true;
  }

  return { status, install, requestDefenderExclusion, dir, verifySync };
}

// ---- Huge pages (Windows "Lock pages in memory") ----
const WHOAMI = sys32('whoami.exe');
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

/** The script that runs as administrator. Its temp file sits in Windows' own Temp folder under a random name, found without any variable. */
const hugePagesScript = sid => [
  ELEVATED,
  `$sid='${sid}'; $n=[guid]::NewGuid().ToString(); $t=[IO.Path]::Combine([IO.Path]::GetDirectoryName($sys), 'Temp'); $f=[IO.Path]::Combine($t, "beam-lpm-$n.inf"); $db=[IO.Path]::Combine($t, "beam-lpm-$n.sdb"); $secedit=$sys+'\\secedit.exe'`,
  '& $secedit /export /cfg $f /areas USER_RIGHTS | Out-Null',
  '$c = Get-Content $f',
  "$line = $c | Where-Object { $_ -like 'SeLockMemoryPrivilege*' }",
  "if ($line) { if ($line -notmatch [regex]::Escape($sid)) { $c = $c -replace '^(SeLockMemoryPrivilege = .*)$', ('$1,*' + $sid) } }",
  "else { $c = $c -replace '^\\[Privilege Rights\\]$', (\"[Privilege Rights]`r`nSeLockMemoryPrivilege = *\" + $sid) }",
  'Set-Content $f $c -Encoding Unicode',
  '& $secedit /configure /db $db /cfg $f /areas USER_RIGHTS | Out-Null',
  '$ok = $LASTEXITCODE -eq 0',
  'Remove-Item $f, $db -ErrorAction SilentlyContinue',
  'if ($ok) { exit 0 } else { exit 3 }',
].join('\n');

/**
 * Grants "Lock pages in memory" to this Windows account only, through an admin prompt the user approves.
 * Resolves 'granted', 'cancelled' (prompt declined) or 'failed'. Writes markerFile on success.
 */
function requestHugePages(markerFile) {
  if (process.platform !== 'win32') return Promise.resolve('failed');
  const csv = require('node:child_process').execFileSync(WHOAMI, ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true });
  const sid = csv.trim().split(',').pop().replace(/"/g, '');
  if (!/^S-1-[\d-]+$/.test(sid)) throw new Error('Could not read your Windows account ID.');
  const script = hugePagesScript(sid);
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  // -Wait -PassThru so the app learns whether the prompt was approved; a declined prompt throws in Start-Process.
  const outer = `try { $p = Start-Process '${POWERSHELL}' -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile','-EncodedCommand','${encoded}'; exit $p.ExitCode } catch { exit 2 }`;
  return new Promise(resolve => {
    const child = spawn(POWERSHELL, ['-NoProfile', '-Command', outer], { windowsHide: true, stdio: 'ignore' });
    child.on('error', () => resolve('failed'));
    child.on('exit', code => {
      if (code === 0) { fs.writeFileSync(markerFile, new Date().toISOString()); resolve('granted'); }
      else resolve(code === 2 ? 'cancelled' : 'failed');
    });
  });
}

module.exports = { createEngines, XMRIG, xmrigFor, XMRIG_CUDA, SRBMINER, sha256File, hugePagesStatus, requestHugePages, hugePagesScript, ELEVATED };
