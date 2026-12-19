# Roadmap

The owner (BEAM) sets priorities and approves releases. Phases set direction, not a fixed order.

## Phase 1: Foundation ✅ (v0.1.0)
- [x] Electron shell with a hardened renderer (sandbox, CSP, IPC origin check)
- [x] Hardware detection: CPU, RAM, OS, NVIDIA (nvidia-smi), AMD/Intel (WMI)
- [x] Live monitoring: CPU load, RAM, NVIDIA load/temp/power/VRAM/fan
- [x] Compatibility matrix with reasons, safe default limits, recommendations
- [x] Schema-validated settings, atomic saves
- [x] DPAPI-encrypted Gemini key storage
- [x] Network lockdown + Transparency page
- [x] All sections present; unbuilt ones say so plainly
- [x] Unit tests, NSIS installer + portable exe, SHA-256 checksums

## v0.2.0 ✅
- [x] Black and gold BEAM theme (matches beamportal.dev), bundled Geist font
- [x] Signed auto-update: Ed25519-signed SHA256SUMS, hash-checked download, silent install + relaunch
- [x] One logged, allowlisted network client for the main process (`net.js`)
- [x] Per-PC device identity (ID + editable name) for future multi-device features
- [x] Accepts all Google AI Studio key formats

## Phase 2: Mining infrastructure
- [x] Engine manifest + verified download (SHA-256 pinned from XMRig's SHA256SUMS; GPG check of SHA256SUMS still to do)
- [x] XMRig CPU mining (RandomX) with pool presets (MoneroOcean XMR, unMineable BTC), fees shown before start
- [x] Explicit consent before starting (checkbox on the Mining page)
- [x] Process supervisor: start/stop, crash restart with backoff, log viewer (pause/resume still to do)
- [x] Temperature guard (stops above the CPU limit where Windows reports temperature)
- [ ] Benchmark per algorithm, results stored
- [x] xmrig-cuda (NVIDIA) GPU mining: KawPow via MoneroOcean, paid in XMR
- [ ] OpenCL (AMD) GPU mining; a GPU route that pays BTC (unMineable dropped KawPow)
- [x] Defender guidance (user-approved exclusion of the engine folder only, never silent)

## Phase 3: Profitability engine + BEAM Intelligence
- [ ] Data providers with source + timestamp: CoinGecko (prices), network stats from pool/explorer APIs
- [ ] Net calculator: hashrate × share of network × reward × price − power cost − pool/conversion fees
- [ ] Stale-data handling (refuse to switch on old data)
- [x] GPU auto-switching for BTC on zpool: real 24 h pay x this card's measured hashrate, 10% switch margin, 15 min recheck, measures unknown algorithms first (v0.2.15)
- [x] Same for the CPU: RandomX on unMineable vs zpool CPU algorithms (v0.2.16)
- [ ] Payout-threshold awareness (one pool reaching its minimum sooner)
- [ ] History in local SQLite or JSON-lines

### BEAM Intelligence (Gemini), part of Phase 3
- [x] User key only; model chosen from free-tier Flash/Flash-Lite at build time, user-selectable (v0.3.0)
- [x] Function calling restricted to read-only app data + "propose setting change" (validated, needs a click) (v0.3.0)
- [x] Consent toggle for sharing mining data (exists in Settings already) (v0.3.0)
- [x] Coin advisor: reads the auto-switch table (hashrates, pay, fees, payout routes) and explains or proposes the best coin for the user's payout address; never switches without the rules above or a click (v0.3.0)
- [ ] Usage meter (done v0.3.0), 429 message (done), response cache, offline fallback

## Phase 4: Payouts ✅ (v0.3.6)
- [x] Pool balance and payout readers (public pool APIs), Earnings card (v0.2.14)
- [x] Robinhood BTC deposit address as the payout destination (Bitcoin network only), no Robinhood login ever
- [x] Pools convert mined coins to BTC (zpool, unMineable), fees shown on the Mining page
- [x] BTC address checksum check (base58check, bech32, bech32m): a typo is refused before mining starts (v0.3.6)
- Dropped 2026-12-19: address book, "received in wallet" tracking (one address is enough; Robinhood already shows deposits)

## Phase 5: Advanced
- [ ] Schedules, gaming mode (pause when a fullscreen app or game runs), notifications
- [x] Analytics page: pay rate, confirmed earnings, speed, GPU temperature, time per algorithm; 90 days kept locally (v0.4.1)
- [ ] AMD live telemetry (ADLX), multi-GPU tuning

## Phase 6: Security and public Windows release
- [x] Signed updates without a paid certificate (Ed25519 release key)
- [ ] GitHub build-provenance attestations on every release (workflow ready)
- [ ] Reproducible build verification guide
- [ ] Publish the Windows release on GitHub and beamportal.dev (macOS shown as "Coming soon")
- [ ] External security review, threat model refresh, `npm audit` gate in CI

## After the Windows release
- [x] Multi-device and account: address + password, encrypted home-network sync, pool-reported PCs anywhere, all PCs in Profitability and Analytics; read-only (v0.5.0, [MULTI_DEVICE.md](MULTI_DEVICE.md))
- [ ] Remote PCs beyond the home network with full history (would need a relay server; not planned)
- [ ] Phase 7: macOS release, separate DMG, Keychain, notarization ([MACOS.md](MACOS.md))

## Decisions on record
- No Authenticode certificate for now (cost); integrity via Ed25519-signed checksums + attestations. SmartScreen warnings are expected.
- Security contact: contact@beamportal.dev, https://beamportal.dev/contact

## Owner actions needed
- [ ] Approve creating the public GitHub repo (and confirm the account)
