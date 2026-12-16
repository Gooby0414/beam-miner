# Research notes (2026-12-16)

Findings behind the Phase 1 decisions. Re-check anything marked *verify* before relying on it.

## Mining engines
- **XMRig 6.27.0** (2026-11-23), GPL-3.0. Release assets include `windows-x64.zip`, `SHA256SUMS` and `SHA256SUMS.sig`. Source `src/donate.h`: `kDefaultDonateLevel = 1`, `kMinimumDonateLevel = 1`, so official binaries always give at least 1% to the XMRig developers. CUDA via the separate `xmrig-cuda` plugin. Supports RandomX, GhostRider, KawPow and others. Checked through the GitHub API.
- **lolMiner, SRBMiner-MULTI, Rigel, GMiner**: closed source, built-in dev fees (roughly 0.65–2%), can't be audited. Opt-in only, if ever. *Verify current fees.*
- **TeamRedMiner**: AMD-only, closed source, development has largely stopped. Low priority.

## Pools and payouts
- Pools that take a BTC payout address for altcoin mining (e.g. unMineable) exist. A competitor's comparison lists unMineable at about 1% fee and 0.00075 BTC minimum payout. *Verify on the pool's own site before integrating.*
- Most XMR pools (SupportXMR, MoneroOcean, etc.) offer public HTTP APIs for balances by wallet address, with no account needed. *Verify per pool in Phase 5.*
- Robinhood: user supplies a BTC deposit address; BEAM Miner never logs in. Only use networks Robinhood lists for that asset.

## Market data
- CoinGecko has a free (Demo) tier with rate limits. Network difficulty/hashrate is best read from pool or explorer APIs per coin, labelled with source and timestamp. *Verify terms of use in Phase 3.*

## Gemini
- A free tier still exists (Dec 2026) for Flash / Flash-Lite class models through a Google AI Studio key. Third-party trackers disagree on the limits (examples quoted: 5 RPM / 20 RPD to 10 RPM / 1,500 RPD for Flash). The top models are paid-only. Free-tier prompts may be used by Google to improve products, so mining data sharing stays opt-in. *Verify model names and limits on ai.google.dev at Phase 4 start.*

## Desktop framework
- Electron 45.8.0 is the current stable on npm. Rust toolchain absent on the dev machine; .NET 8 support ended Nov 2026. See ARCHITECTURE.md §1.

## Hardware libraries
- `systeminformation` 6.0.2 (MIT, zero deps): CPU, RAM, WMI GPU list. On Windows: CPU flag list is partial (no `aes`), P/E core split was wrong on a 14900F, CPU temperature unavailable without admin/sensor driver. Handled honestly in the UI.
- `nvidia-smi` (ships with the driver) gives accurate VRAM, load, temp, power.
- AMD live telemetry needs ADLX (C++ SDK). Planned via a small helper or ADLX bindings.

Sources: github.com/xmrig/xmrig (releases API, src/donate.h); releases.electronjs.org; ai.google.dev/gemini-api/docs/rate-limits; kryptex.com/articles/unmineable-alternative-en (competitor page).
