# BEAM Miner

**Your hardware. Your crypto. Your control.**

BEAM Miner is a free, open-source cryptocurrency mining manager for Windows and macOS. It finds what your PC can mine, runs vetted mining engines, compares real net profit, and pays out to wallets you choose. There is **no developer fee, no telemetry, and no remote access**.

> **Status: v0.6.3, first full release. Windows 10/11 (CPU and NVIDIA GPU) and macOS 12+ (Apple Silicon and Intel, CPU), paid in BTC to your own receiving address (CPU via unMineable, GPU via zpool) or XMR (MoneroOcean). Link your PCs and Macs with one account. Free, open source, 0% developer fee.** AMD GPU mining is not built yet. MacBooks pause mining on battery unless "Keep mining on battery power" is on in Settings.
>
> **Downloads:** Windows: [BEAM-Miner-Setup.exe](https://github.com/Gooby0414/beam-miner/releases/latest/download/BEAM-Miner-Setup.exe). Mac: open Terminal and paste `curl -fsSL https://github.com/Gooby0414/beam-miner/releases/latest/download/install.sh | bash`, or the [Apple Silicon](https://github.com/Gooby0414/beam-miner/releases/latest/download/BEAM-Miner-mac-arm64.dmg) / [Intel](https://github.com/Gooby0414/beam-miner/releases/latest/download/BEAM-Miner-mac-x64.dmg) disk image. All files: [latest release](https://github.com/Gooby0414/beam-miner/releases/latest).

## What works today (v0.2.0)
- Hardware detection: CPU, RAM, OS, NVIDIA GPUs (accurate VRAM via `nvidia-smi`), AMD/Intel GPUs (via Windows WMI)
- Live monitoring: CPU load, memory, NVIDIA load, temperature, power, VRAM, fan
- Mining compatibility per algorithm and device, with a reason for each verdict
- Safe default limits (threads, temperatures, RAM reserve), editable and validated
- Optional Gemini API key storage, encrypted with Windows DPAPI
- Transparency page: live network log, fee table, data locations
- Mining (CPU + GPU, auto-switch for the best pay), profitability, BEAM Intelligence (Gemini), Analytics
- Account: address + password links all your PCs (encrypted home-network sync, pool view for PCs elsewhere)
- Signed auto-updates: install once, then new versions download, get verified against BEAM's Ed25519 signature, and install with one click (you can turn auto-check off)

## Not done yet
Schedules and gaming mode, AMD live telemetry, Apple notarization for the Mac build. See [docs/ROADMAP.md](docs/ROADMAP.md).

## Known issues
- CPU temperature isn't readable on most Windows PCs without a kernel sensor driver (deliberately not installed). The app shows "not readable" instead.
- AMD GPUs: detected, but there's no live telemetry yet.
- Windows doesn't report AES-NI through WMI; XMRig reports it when mining starts.
- No paid code-signing certificate, so Windows SmartScreen warns on first install ("More info" → "Run anyway"). Verify the download with the signed checksums instead ([how](docs/BUILD.md#verify-a-download)).
- Electron 45 marks the synchronous `safeStorage` API as deprecated; migration is tracked.

## Install
**No release is published yet.** BEAM Miner is in early development and is not ready for everyday use. When releases start, they will be `BEAM-Miner-<version>-setup.exe` (installer) and `-portable.exe` (no install) on the Releases page, with signed checksums ([how to verify](docs/BUILD.md#verify-a-download)). Until then you can build it from source (below).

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
- [Multi-device and accounts design](docs/MULTI_DEVICE.md) · [macOS plan](docs/MACOS.md)
- [Roadmap](docs/ROADMAP.md) · [Research notes](docs/RESEARCH.md) · [Build and verify](docs/BUILD.md)
- [Security policy](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Name and branding](docs/TRADEMARK.md)

## Contact
contact@beamportal.dev · https://beamportal.dev/contact

## Licence
Copyright (C) 2026 BEAM. Licensed under **GPL-3.0-or-later** ([LICENSE](LICENSE)). Third-party components keep their own licences: Electron (MIT), systeminformation (MIT), Geist font (SIL OFL 1.1, `src/renderer/fonts/OFL-Geist.txt`), and in later phases XMRig (GPL-3.0, downloaded separately, not bundled). They are not BEAM creations.

Mining uses electricity and wears hardware. In many places GPU mining costs more in power than it earns. BEAM Miner will show you the net number before you start, but it can't promise profit.
