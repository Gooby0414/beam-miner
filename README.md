# BEAM Miner

**Your hardware. Your crypto. Your control.**

BEAM Miner is a free, open-source cryptocurrency mining manager for Windows. It finds what your PC can mine, runs vetted mining engines, compares real net profit, and pays out to wallets you choose. There is **no developer fee, no telemetry, and no remote access**.

> **Status: v0.1.0, Phase 1 preview. It does not mine yet.** This build detects and monitors your hardware and stores settings. Mining engines arrive in Phase 2. Every unbuilt section in the app says so.

## What works today (v0.1.0)
- Hardware detection: CPU, RAM, OS, NVIDIA GPUs (accurate VRAM via `nvidia-smi`), AMD/Intel GPUs (via Windows WMI)
- Live monitoring: CPU load, memory, NVIDIA load, temperature, power, VRAM, fan
- Mining compatibility per algorithm and device, with a reason for each verdict
- Safe default limits (threads, temperatures, RAM reserve), editable and validated
- Optional Gemini API key storage, encrypted with Windows DPAPI
- Transparency page: live network log (v0.1.0 makes zero connections), fee table, data locations

## Not done yet
Mining, pools, profitability, BEAM Intelligence, wallets and payouts, analytics, code signing, auto-update. See [docs/ROADMAP.md](docs/ROADMAP.md).

## Known issues
- CPU temperature isn't readable on most Windows PCs without a kernel sensor driver (deliberately not installed). The app shows "not readable" instead.
- AMD GPUs: detected, but there's no live telemetry yet.
- Windows doesn't report AES-NI through WMI; the Phase 2 benchmark will confirm it.
- The installer isn't code-signed, so Windows SmartScreen will warn ("More info" → "Run anyway").
- Electron 45 marks the synchronous `safeStorage` API as deprecated; migration is tracked.

## Install
Download `BEAM-Miner-<version>-setup.exe` (installer) or `-portable.exe` (no install) from Releases, and check its SHA-256 against `SHA256SUMS.txt` ([how](docs/BUILD.md#verify-a-download)).

## Develop
```powershell
npm ci
node node_modules/electron/install.js
npm start      # run the app
npm test       # unit tests
npm run dist   # build installer + portable exe into dist/
```

## Docs
- [Architecture, stack, security design](docs/ARCHITECTURE.md)
- [Transparency: network, fees, privacy, release integrity](docs/TRANSPARENCY.md)
- [Roadmap](docs/ROADMAP.md) · [Research notes](docs/RESEARCH.md) · [Build and verify](docs/BUILD.md)
- [Security policy](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Name and branding](docs/TRADEMARK.md)

## Licence
Copyright (C) 2026 BEAM. Licensed under **GPL-3.0-or-later** ([LICENSE](LICENSE)). Third-party components keep their own licences: Electron (MIT), systeminformation (MIT), and in later phases XMRig (GPL-3.0, downloaded separately, not bundled). They are not BEAM creations.

Mining uses electricity and wears hardware. In many places GPU mining costs more in power than it earns. BEAM Miner will show you the net number before you start, but it can't promise profit.
