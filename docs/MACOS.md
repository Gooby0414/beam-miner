# macOS release plan

**Status: released (macOS 13 or newer, CPU mining).** Not notarized: there is no paid Apple Developer account. Below is the original plan, kept for reference.

## Approach
One product with separate native downloads: the same Electron codebase and shared logic, with platform modules where the OS differs. A DMG and a signed, notarized `.app` bundle.

## Already portable in the current code
| Area | Windows | macOS plan |
|---|---|---|
| CPU / RAM detection | systeminformation (WMI) | systeminformation (sysctl), works as-is |
| Secret storage | safeStorage → DPAPI | safeStorage → **Keychain**, works as-is |
| Settings, config validation, updater verification | shared | shared |
| UI | shared | shared, plus native menu bar |

## Needs macOS-specific work (verify before advertising)
- **Engines:** XMRig publishes `macos-arm64` and `macos-x64` builds (RandomX on CPU). Apple Silicon GPU mining has no maintained open-source engine. Assume **CPU-only** on Mac until proven otherwise.
- **Hardware telemetry:** no `nvidia-smi`. Temperatures and power need `powermetrics` (requires admin) or IOKit/SMC readers. Thermal throttling on laptops needs a battery and lid-aware guard.
- **Power:** don't mine on battery by default; respect Low Power Mode.
- **Security:** Developer ID signing and notarization are required for a smooth install. They need an Apple Developer account (paid), which is an owner decision. Without it, users must bypass Gatekeeper manually, and the docs must say so honestly.
- **Updates:** the same Ed25519-signed checksum flow; the DMG replaces the `.app`.
- **Launch at login:** `SMAppService` via Electron's `setLoginItemSettings`, opt-in only.

## Release checklist (later)
- [ ] Intel and Apple Silicon test machines
- [ ] CPU benchmark parity with XMRig's own results
- [ ] Separate compatibility table in this file
- [ ] Website shows macOS as "Coming soon" until all of the above pass
