# Security policy

## Reporting a vulnerability
Report privately, never in a public issue:
- Email: **contact@beamportal.dev**
- Contact form: **https://beamportal.dev/contact**
- Or GitHub's private vulnerability reporting (Security tab → "Report a vulnerability") on the official repository.

We aim to reply within 7 days.

## Scope
Most wanted: anything that could start mining without consent, redirect rewards, leak the stored API key, let a web page or engine run code in the app, or make network connections not listed in [docs/TRANSPARENCY.md](docs/TRANSPARENCY.md).

## Current state (v0.6.11), stated honestly
- No independent security audit has been done (only AI-agent reviews of 0.6.3 to 0.6.6).
- Releases are **not Authenticode-signed** (no paid certificate, by owner decision), so Windows SmartScreen warns on first run. Integrity is instead proven by an **Ed25519 signature over SHA256SUMS.txt** (public key: `release-key.pub.pem`), checked by the app before any update installs. The release files are built on the owner's PC (Windows) and on GitHub's Mac runners, and have no GitHub build-provenance attestation.
- Auto-update only accepts files whose SHA-256 is in a checksum list carrying a valid BEAM signature, downloaded over HTTPS from allowlisted GitHub hosts.
- The release signing key is kept offline, outside the repository. If it leaks, the fix is a new key shipped in a manual release.
- The renderer is sandboxed with a strict CSP; IPC accepts only the app's own page.
- All main-process traffic goes through one allowlisted, logged client (`src/main/net.js`).
- macOS builds are ad-hoc signed (no Apple Developer ID yet). A program already running as you on that Mac could modify the installed app there. That stays on that one Mac: updates install only builds signed with the offline release key, and linked PCs exchange shared settings and the Gemini key, never code. Before release, every Mac and Windows build is checked file by file against official Electron and this source.
- Anyone with your account password on your home network can change the shared settings on your other PCs. That is limited to safe directions: temperature limits can only go down (not below 70 °C), and the auto-switch can't be told to skip every algorithm. Removing a PC only hides it on this PC; if it was lost or hacked, sign in again with a new password on the PCs you keep, replace the Gemini key (it had a copy) and check the shared settings.
- Releases are checked for known vulnerabilities in what ships (`npm audit --omit=dev`). That check doesn't cover Electron or the build tools; Electron is kept current by hand.
- A program already running as you on the same computer is outside what BEAM Miner can stop: it could click its dialogs, re-create its encrypted copy of the payout address, or win a race against the file checks. The checks make that harder and more visible, not impossible.

BEAM Miner is not claimed to be "secure" or "malware-proof". Controls and their status are listed in [docs/ARCHITECTURE.md §6](docs/ARCHITECTURE.md#6-security-architecture).

## Supported versions
Only the latest release gets security fixes during the 0.x series.
