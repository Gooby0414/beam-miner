# Changelog

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versioning: SemVer.

## [Unreleased]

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
