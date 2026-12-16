# Security policy

## Reporting a vulnerability
Please use GitHub's **private vulnerability reporting** (Security tab → "Report a vulnerability") on the official repository. Don't open a public issue for security bugs. We aim to reply within 7 days.

## Scope
Most wanted: anything that could start mining without consent, redirect rewards, leak the stored API key, let a web page or engine run code in the app, or make network connections not listed in [docs/TRANSPARENCY.md](docs/TRANSPARENCY.md).

## Current state (v0.1.0), stated honestly
- No independent security audit has been done.
- Releases are **not code-signed** yet.
- No auto-update exists, so there is no update channel to attack yet.
- The renderer is sandboxed with a strict CSP; IPC accepts only the app's own page.
- Known gap: the main process will need its own logged network client before Phase 2 adds downloads.

BEAM Miner is not claimed to be "secure" or "malware-proof". Controls and their status are listed in [docs/ARCHITECTURE.md §6](docs/ARCHITECTURE.md#6-security-architecture).

## Supported versions
Only the latest release gets security fixes during the 0.x series.
