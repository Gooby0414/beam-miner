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

## Phase 2: Mining infrastructure
- [ ] `net.js`: single logged HTTP client for the main process
- [ ] Engine manifests + verified download (SHA-256 + XMRig GPG-signed SHA256SUMS)
- [ ] XMRig CPU mining (RandomX/XMR) with pool presets, fees shown before start
- [ ] Explicit "Start mining" consent dialog: engine, pool, wallet, hardware, fees
- [ ] Process supervisor: start/stop/pause/resume, crash restart with backoff, log viewer
- [ ] Temperature and resource guard (pause above limits)
- [ ] Benchmark per algorithm, results stored
- [ ] xmrig-cuda (NVIDIA) and OpenCL (AMD) GPU mining
- [ ] Defender guidance (user-approved exclusion, never silent)

## Phase 3: Profitability engine
- [ ] Data providers with source + timestamp: CoinGecko (prices), network stats from pool/explorer APIs
- [ ] Net calculator: hashrate × share of network × reward × price − power cost − pool/conversion fees
- [ ] Stale-data handling (refuse to switch on old data)
- [ ] Auto-switching with threshold %, minimum run time, payout-threshold awareness
- [ ] History in local SQLite or JSON-lines

## Phase 4: BEAM Intelligence (Gemini)
- [ ] User key only; model chosen from free-tier Flash/Flash-Lite at build time, user-selectable
- [ ] Function calling restricted to read-only app data + "propose setting change" (validated, needs a click)
- [ ] Consent toggle for sharing mining data (exists in Settings already)
- [ ] Usage meter, response cache, 429 backoff, offline fallback

## Phase 5: Wallets and payouts
- [ ] Address book: coin + network + address, format and checksum validation (XMR base58, BTC bech32/base58check)
- [ ] Robinhood BTC deposit address as a BTC destination (Bitcoin network only), no Robinhood login ever
- [ ] Pool balance and payout readers (public pool APIs)
- [ ] Optional pool-side conversion (e.g. pools that pay XMR-mined rewards in BTC), with every fee shown
- [ ] Clear states: estimated → pending → confirmed → paid → received

## Phase 6: Advanced
- [ ] Schedules, gaming mode (pause when a fullscreen app or game runs), notifications
- [ ] Analytics charts, AMD live telemetry (ADLX), multi-GPU tuning

## Phase 7: Security and public release
- [ ] Code signing (certificate needed: owner decision and cost)
- [ ] Signed auto-update, reproducible build verification guide
- [ ] External security review, threat model refresh, `npm audit` gate in CI

## Owner actions needed
- [ ] Choose the GitHub account/org for the public repo and approve creating it (see README)
- [ ] Decide on code-signing certificate (Azure Trusted Signing or OV cert)
- [ ] Set up a security contact email for SECURITY.md
