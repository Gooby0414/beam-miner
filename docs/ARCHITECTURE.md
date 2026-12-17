# BEAM Miner architecture

Status: Phase 1 (foundation) implemented. Everything marked *planned* does not exist yet.

## 1. Technology stack (and why)

| Choice | Picked | Rejected alternatives |
|---|---|---|
| Desktop shell | **Electron 45** (pinned 45.8.0) | **Tauri**: smaller binaries and a Rust core, but needs a Rust + MSVC toolchain on every contributor's machine and in CI; worth revisiting later. **.NET WPF/WinUI**: strong Windows integration, but .NET 8 support ended Nov 2026, WPF theming is slow to build, and a portable build is harder. |
| Language | Plain JavaScript (CommonJS), no build step | TypeScript adds a compiler to the supply chain and a build step; JSDoc types can be added later. |
| UI | Vanilla HTML/CSS/JS, no framework | React/Vue add hundreds of transitive packages to audit, for a UI this size. |
| Hardware | `systeminformation` 6.0.2 (MIT, zero dependencies) plus `nvidia-smi` | LibreHardwareMonitor gives CPU temperatures but needs a kernel driver, a security risk we don't want in v1. |
| Secrets | Electron `safeStorage` = **Windows DPAPI** | Plain files; keytar (archived). |
| Tests | `node:test` (built in) | Jest/Vitest: unnecessary dependencies. |
| Packaging | electron-builder 26: NSIS installer + portable exe | Squirrel (its install script is denied). |

Runtime dependency count: **1** (`systeminformation`). Everything else is dev-only.

## 2. System architecture

```
┌──────────────────── Renderer (sandboxed, no Node) ────────────────────┐
│ index.html · app.js · styles.css   CSP: default-src 'none', no network│
└──────────────▲─────────────────────────────────────────────────────────┘
               │ window.beam.*  (preload.js, contextBridge, invoke only)
┌──────────────┴──────────────── Main process ──────────────────────────┐
│ main.js      window, IPC (rejects non-file: frames), network lockdown │
│ hardware.js  detection + telemetry (WMI via systeminformation, nvidia-smi)
│ capabilities.js  pure: hardware → algorithms, limits, recommendations │
│ config.js    schema-validated settings.json, atomic writes            │
│ secrets.js   DPAPI-encrypted API keys, never sent to the renderer     │
│ net.js       the only internet client: HTTPS host allowlist + log     │
│ updater.js   Ed25519-signed checksum check → verified silent update   │
│ planned: engines/ (Phase 2) · profit/ (3) · ai/ (4) · wallets/ (5)    │
└──────────────┬────────────────────────────────────────────────────────┘
               │ planned: child processes with visible windows/logs
        XMRig (CPU/GPU) · other engines after review
```

Rules that hold for every phase:

1. **The renderer never touches the network or Node.** All I/O is in the main process behind named IPC calls.
2. **All main-process HTTP goes through `net.js`**: HTTPS only, host allowlist checked on every redirect hop, every request logged to the Transparency page (query strings stripped).
3. **Deterministic code makes money decisions.** Gemini explains and suggests; its suggestions go through the same validation as the settings UI (`config.applyPatch`) and need the user's click.
4. **Every value from disk, the network, AI, or the UI is validated** before use (see `config.js` SCHEMA).

## 3. Directory structure

```
BeamMiner/
  src/main/        main process (Node)
  src/renderer/    UI (browser sandbox)
  test/            node:test unit tests
  scripts/         build helpers (checksums)
  docs/            architecture, roadmap, transparency, research, build, trademark
  .github/         CI, Dependabot
  planned: src/main/engines/  engine manifests + process supervisor
           src/main/profit/   data providers + calculator
           src/main/ai/       Gemini client, tool whitelist
           src/main/wallets/  address validation, pool balance readers
```

## 4. Mining engine integration strategy (Phase 2)

- Engines are **external executables, downloaded on demand, never bundled** in the installer. That keeps the installer clean for antivirus scanners and lets users decline any engine.
- Each engine has a **manifest committed to this repo**: version, official download URL, expected SHA-256, signature info, licence, built-in fee, supported algorithms/devices. Changing a hash means a reviewed pull request.
- Download flow: official GitHub release only → check SHA-256 against the manifest *and* the release's signed `SHA256SUMS` (XMRig signs it with GPG) → extract to `%LOCALAPPDATA%\BEAM Miner\engines\<name>\<version>` → refuse to run on any mismatch.
- Supervisor: spawn with an explicit config file (no hidden args), read stats from the engine's local HTTP API (XMRig `127.0.0.1` only, access token), restart with backoff on crash, stop on temperature limits.
- First engine: **XMRig 6.27.0** (GPL-3.0). Official binaries enforce a **1% minimum donation** to the XMRig developers (`kMinimumDonateLevel = 1` in `src/donate.h`). This is disclosed in the UI. A 0% fee would require building XMRig from source in our CI, which is a later option.
- GPU: XMRig with `xmrig-cuda` (NVIDIA) / OpenCL (AMD) first. Closed-source GPU miners (lolMiner, SRBMiner, etc.) charge their own dev fees and can't be audited; they'll only be added as opt-in with the fee shown.
- Windows Defender flags any miner as PUA (potentially unwanted application). The app will explain this and ask the user to approve a folder exclusion themselves. It will **never** add exclusions silently.

## 5. Hardware compatibility strategy

- Detection runs on every launch, locally (`hardware.detect()`), and never assumes the developer's PC.
- NVIDIA: `nvidia-smi` gives accurate VRAM and live load/temp/power. AMD: detected through WMI; **live AMD telemetry is not implemented yet** (planned: ADLX). Intel GPUs: detected, no mining support.
- CPU temperature: Windows doesn't expose it without a kernel driver. Shown as *not readable* instead of a fake number.
- AES-NI: Windows' flag list is partial, so a missing flag there means *unknown*, and the Phase 2 benchmark confirms it.
- `capabilities.js` maps hardware to algorithms with `supported / limited / unsupported` and a reason for each. Unsupported hardware still gets the full app.
- Default limits: half the logical threads, capped at L3 MB / 2 (RandomX needs ~2 MB L3 per thread), CPU 85 °C, GPU 80 °C, 4 GB RAM kept free.

## 5b. Platform strategy
Windows ships first; macOS gets a separate native release later ([MACOS.md](MACOS.md)). Shared logic (config, capabilities, updater verification, UI) stays OS-neutral; OS-specific code lives behind small modules (`hardware.js` today, an engine-binary table in Phase 2). Multi-device and accounts are optional layers fed by a stats snapshot ([MULTI_DEVICE.md](MULTI_DEVICE.md)), so the engine never depends on them.

## 6. Security architecture

| Threat | Control | Status |
|---|---|---|
| Hidden mining | No engine code exists; later, mining only starts from a user click, with a persistent status indicator and visible engine process | Phase 1: by construction |
| Remote control / backdoor | No listening sockets, no remote command channel, IPC limited to `file:` frames | Implemented |
| Renderer compromise | `sandbox`, `contextIsolation`, no `nodeIntegration`, strict CSP, navigation and new windows blocked, all permission requests denied | Implemented |
| Unexpected network traffic | CSP `connect-src 'none'` + `webRequest` blocks and logs every non-local request | Implemented (renderer) |
| Credential theft | API keys DPAPI-encrypted, never sent to the UI; no fields for seeds, private keys or exchange logins | Implemented |
| Tampered settings | Schema validation, range clamps, unknown keys dropped, corrupt files kept aside | Implemented |
| Compromised engine binaries | Pinned manifests, SHA-256 + signature check, official sources only | Planned (Phase 2) |
| Supply chain | 1 runtime dependency, exact version pins, lockfile, `npm` install scripts blocked by default, Dependabot, SBOM | Partly implemented |
| Malicious updates | Ed25519 signature over SHA256SUMS (offline key, public key in app and repo) + SHA-256 of the download, both required before running the installer | Implemented (tested with tampered file, bad and missing signature) |
| Fee redirection | No BEAM wallet in code; pool usernames come only from user-entered addresses; fee table published | Phase 1: by construction |

No claim here means "secure". It means "this control exists and has a test or a manual check". See `SECURITY.md` for known gaps.
