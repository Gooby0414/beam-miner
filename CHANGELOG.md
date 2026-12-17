# Changelog

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versioning: SemVer.

## [Unreleased]

## [0.2.2] - 2026-12-16
- Test build to prove the hands-free update path (0.2.1 updated itself to 0.2.2 on close).

## [0.2.1] - 2026-12-16
### Added
- Verified updates install automatically when you close the app (no clicks); "Restart and update" still works for an immediate update.
- Developer update channel: `updates.localFolder` in settings.json points the app at a local build folder. Same Ed25519 signature and SHA-256 checks as GitHub; checked every minute. Not settable from the UI.
- `npm run ship`: test, bump the patch version, build, and sign in one command.
### Fixed
- Garbled characters in the app (middle dots, degree signs, dashes and ellipses showed as junk) from a bad text-encoding round-trip in v0.2.0; a test now guards against it.

### Changed
- Phase numbers match the public roadmap: Profitability + Intelligence = 3, Wallets & Payouts = 4, Advanced = 5, Windows release = 6, macOS = 7.

## [0.2.0] - 2026-12-16
### Added
- Signed auto-update: checks the official GitHub releases, verifies an Ed25519 signature over SHA256SUMS.txt and the SHA-256 of the download, then installs silently and relaunches. Portable builds download the new exe next to the old one.
- `net.js`: single main-process network client with an HTTPS host allowlist and logging.
- Per-PC device identity (random ID, editable name) in Settings → This PC.
- Docs: multi-device and optional accounts design, macOS release plan.
- Security contact: contact@beamportal.dev / beamportal.dev/contact.

### Changed
- Black and gold theme matching beamportal.dev, bundled Geist font.
- Recommendations name your CPU and explain that Monero is the coin and RandomX the algorithm.

### Fixed
- Gemini keys in newer Google AI Studio formats (with dots) were rejected.

## [0.1.0] - 2026-12-16
### Added
- Phase 1 foundation: Electron 45 shell with sandboxed renderer, strict CSP, IPC origin checks.
- Hardware detection (CPU, RAM, OS, NVIDIA via nvidia-smi, AMD/Intel via WMI) and live monitoring.
- Algorithm compatibility matrix (RandomX, GhostRider, KawPow, Autolykos v2, Etchash) with reasons.
- Safe default limits and schema-validated settings with atomic saves.
- DPAPI-encrypted Gemini API key storage.
- Transparency page with a live network log; the app makes no network connections.
- NSIS installer, portable exe, SHA-256 checksum script, CycloneDX SBOM script, CI workflow.
- Docs: architecture, roadmap, transparency, research, build, trademark policy.

### Not included
- Any mining. Engines arrive in Phase 2.
