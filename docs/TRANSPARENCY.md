# BEAM Transparency Initiative

Verify what BEAM Miner does yourself instead of trusting claims. Each item says whether it is **implemented** or **planned**.

## Network connections

| Destination | Purpose | When | Status |
|---|---|---|---|
| api.github.com, github.com, objects/release-assets.githubusercontent.com | Check for and download signed updates from the official repo | At launch and every 6 h if "Check automatically" is on (default), or when you click Check now | **Implemented**, logged on the Transparency page |
| *(anything else)* | — | — | **Blocked**: the UI has CSP `connect-src 'none'` and a request blocker; the main process uses an HTTPS host allowlist (`src/main/net.js`) |
| github.com (xmrig/xmrig, xmrig/xmrig-cuda, doktor83/SRBMiner-Multi releases) | Download mining engines from official releases | When you install an engine | Implemented: SHA-256 pinned in src/main/engines.js. SRBMiner-MULTI is closed source with a 0.85% built-in fee; it's only used for GPU algorithms XMRig lacks, never run as admin, MSR tweaks off |
| zpool.ca (/api/status), api.moneroocean.stream (/network/stats), api.coingecko.com | Pay per algorithm for the CPU and GPU auto-switch (RandomX is priced from Monero's difficulty, reward and XMR/BTC price) | While mining for BTC, every 15 min; and while signed in, every 5 min if the pools report another PC of yours | Implemented, logged on the Transparency page; no address sent |
| `generativelanguage.googleapis.com` | BEAM Intelligence (Gemini), only when you ask a question, with your own API key (sent in a header, never in the URL). Your question, the conversation so far, and, only if you allow it in Settings, a snapshot of hashrates, auto-switch tables, earnings totals and hardware model, for this PC and your linked ones (numbered, never by name). Never your receiving address, key, PC names, or files. | Only when you press Ask on the Intelligence page | **Implemented** (v0.3.0), logged on the Transparency page; mining stats only with the Settings > Privacy toggle on |
| Your chosen mining pool | Submit shares (Stratum) | Only while mining | Implemented: the engine connects directly to MoneroOcean (XMR), or unMineable and zpool (BTC); encrypted (TLS) where the pool offers it, unencrypted only if that fails; the pool is logged in the app |
| The engine developers' own servers | XMRig (1% of the time) and SRBMiner-MULTI (0.85% to 1%) mine for their developers, built into their official releases | Only while mining | The engines choose these servers themselves, so they are **not** in the app's log. BEAM gets nothing from them |
| api.unminable.com, zpool.ca, api.moneroocean.stream, api.coingecko.com | Your earnings card: balance waiting and already paid for **your receiving address** (the only thing sent), plus the coin's USD price | On the Mining page, every 10 min while the app is open, or Refresh | **Implemented**, logged on the Transparency page; totals saved locally in `earnings.json` |
| zpool.ca (/api/walletEx), api.unminable.com (/v4/address, /v4/account/…/workers) | Account page: which of your workers the pools see mining to **your receiving address** (the only thing sent), with speed per algorithm | Only when you're signed in to an account: when the Account page opens and every 5 min | **Implemented** (v0.5.0), logged on the Transparency page |
| Your other PCs on the home network | Account sync: UDP broadcast on port 47821 to find them, then plain HTTP on a random port with every body AES-256-GCM encrypted, to swap status and history. Everything is sealed with a key made from your address + password; your address and password are never in the messages | While Account → Link my other PCs is on (on by default, switch it off per PC); every 30 s on networks where your PCs synced before. After a day without a sync (or before the first one) it also looks on whatever network this computer is on, in the first hour of every six. Not in the app's log | **Implemented** (v0.5.0, hardened in v0.5.2); home network only (non-local addresses are refused), never the internet; Windows Firewall asks you first |

How to check: open the Transparency page, or watch the process in Resource Monitor → Network, or with Wireshark. Any connection not in this table is a bug and should be reported.

## Developer fee: 0%

- **Implemented (by construction):** the source contains no BEAM wallet address and no fee logic. Search the repo for `donate`, `fee`, or `wallet` to check.
- Third-party fees are listed in the app: XMRig official binaries have a 1% minimum donation to the XMRig developers; pools charge their own fees.
- Planned: the engine config file BEAM Miner writes will be viewable in the app before mining starts, so you can see the exact pool URL and username (your address).

## Privacy

- No telemetry, usage tracking or crash reporting. **Implemented**: no such code exists. The optional account (v0.5.0) has no server: it only links your own PCs on your home network, end-to-end encrypted, and reads pool reports for your address. (The Analytics page is your own history, read from a file on this PC; nothing is sent anywhere.)
- Stored locally in `%APPDATA%\BEAM Miner\` (installed) or `%APPDATA%\beam-miner\` (from source): `settings.json` (plain text, readable, includes this PC's random device ID and name) `secrets.json` (Gemini key, account key and a copy of your payout address, DPAPI-encrypted), `beam.log` (why the app started, updated or stopped; it names your PCs and their home-network addresses, never payout addresses or keys), `history.jsonl` (what each device mined, its speed, estimated pay and GPU temperature every 5 minutes, kept 90 days, for the Analytics page), `earnings.json`, `benchmarks*.json`, `ai-usage.json`, and when signed in: `account.json` (plain text: your address, joined date, removed PCs, and for each linked PC its name, home-network address, hardware and last status, plus your home network's address range) and `peers/*.jsonl` (history your other PCs shared, 30 days). The account key is in `secrets.json` (DPAPI); the password itself is never stored. Electron also keeps a normal browser cache there.
- The update check sends GitHub a normal HTTPS request with the `User-Agent: BEAM-Miner` header and your IP address (unavoidable for any download). Turn it off in Settings → Updates.
- `updates.localFolder` (developer channel, off unless set by hand in settings.json) reads signed builds from a folder on this PC instead of GitHub. No network is used for that check.
- Never collected: seed phrases, private keys, exchange logins (Robinhood or any other).
- Honest limit: pools publish speed and earnings per address for anyone who knows it. The account password protects what your PCs share with each other, not what the pools publish.

## Release integrity

| Item | Status |
|---|---|
| Public source code | **Published**: github.com/Gooby0414/beam-miner |
| SHA-256 checksums (`dist/SHA256SUMS.txt`) | **Implemented** (`npm run checksums`) |
| Build workflow published (GitHub Actions) | **Implemented** (`.github/workflows/ci.yml` and `mac.yml`) |
| Pinned dependencies + lockfile | **Implemented** |
| SBOM (CycloneDX) | **Implemented** (`npm run sbom`) |
| Ed25519 signature over SHA256SUMS.txt (`release-key.pub.pem`) | **Implemented** (`npm run checksums` signs when the offline key is present; the app verifies before updating) |
| Authenticode code signing | Not planned for now (cost); SmartScreen will warn |
| Build provenance (GitHub attestations) | Only on CI's own test builds. The released files have none; check their signature instead |
| Reproducible builds (bit-for-bit) | Planned; Electron builds aren't bit-reproducible yet. See BUILD.md |
| Independent security audit | Not done. None has been claimed. |
