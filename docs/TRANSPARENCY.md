# BEAM Transparency Initiative

Verify what BEAM Miner does yourself instead of trusting claims. Each item says whether it is **implemented** or **planned**.

## Network connections

| Destination | Purpose | When | Status |
|---|---|---|---|
| *(none)* | v0.1.0 makes no network connections | — | **Implemented**: CSP `connect-src 'none'` and a request blocker log all attempts on the Transparency page |
| github.com / objects.githubusercontent.com | Download mining engines from official releases | When you install an engine | Planned (Phase 2) |
| Your chosen mining pool | Submit shares (Stratum) | Only while mining | Planned (Phase 2) |
| api.coingecko.com + pool/explorer APIs | Prices and network stats | When profitability is enabled | Planned (Phase 3) |
| generativelanguage.googleapis.com | Gemini, with **your** key | Only when you use BEAM Intelligence | Planned (Phase 4) |

How to check: open the Transparency page, or watch the process in Resource Monitor → Network, or with Wireshark. Any connection not in this table is a bug and should be reported.

## Developer fee: 0%

- **Implemented (by construction):** the source contains no BEAM wallet address and no fee logic. Search the repo for `donate`, `fee`, or `wallet` to check.
- Third-party fees are listed in the app: XMRig official binaries have a 1% minimum donation to the XMRig developers; pools charge their own fees.
- Planned: the engine config file BEAM Miner writes will be viewable in the app before mining starts, so you can see the exact pool URL and username (your address).

## Privacy

- No telemetry, analytics, crash reporting, or accounts. **Implemented**: no such code exists.
- Stored locally in `%APPDATA%\beam-miner\`: `settings.json` (plain text, readable) and `secrets.json` (Gemini key, DPAPI-encrypted). Electron also keeps a normal browser cache there.
- Never collected: seed phrases, private keys, exchange logins (Robinhood or any other).

## Release integrity

| Item | Status |
|---|---|
| Public source code | Ready; repo creation waiting for owner approval |
| SHA-256 checksums (`dist/SHA256SUMS.txt`) | **Implemented** (`npm run checksums`) |
| Build workflow published (GitHub Actions) | **Implemented** (`.github/workflows/ci.yml`), runs once the repo exists |
| Pinned dependencies + lockfile | **Implemented** |
| SBOM (CycloneDX) | **Implemented** (`npm run sbom`) |
| Authenticode code signing | Planned, needs a certificate |
| Signed releases / build provenance (GitHub attestations) | Planned |
| Reproducible builds (bit-for-bit) | Planned; Electron builds aren't bit-reproducible yet. See BUILD.md |
| Independent security audit | Not done. None has been claimed. |
