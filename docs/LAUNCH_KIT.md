# BEAM Miner v0.6.3 launch kit

Everything needed to put the release on beamportal.dev. Copy the sections you need.
v0.6.3 is the first full release: Windows and macOS, and linking several PCs/Macs with one account (out of beta).

---

## 1. Download links

The GitHub release `v0.6.3` is published (2026-12-20), Windows and macOS in one release. Every link below is permanent: it always serves the newest release.

| What | Link | Size |
|---|---|---|
| **Windows (one click)** | https://github.com/Gooby0414/beam-miner/releases/latest/download/BEAM-Miner-Setup.exe | 116 MB |
| **Mac, one-line install (recommended)** | Terminal: `curl -fsSL https://github.com/Gooby0414/beam-miner/releases/latest/download/install.sh \| bash` | |
| Mac disk image, Apple Silicon (M1-M4) | https://github.com/Gooby0414/beam-miner/releases/latest/download/BEAM-Miner-mac-arm64.dmg | 115 MB |
| Mac disk image, Intel | https://github.com/Gooby0414/beam-miner/releases/latest/download/BEAM-Miner-mac-x64.dmg | 122 MB |
| Checksums / signature | https://github.com/Gooby0414/beam-miner/releases/latest/download/SHA256SUMS.txt, https://github.com/Gooby0414/beam-miner/releases/latest/download/SHA256SUMS.txt.sig | |
| Always-latest page | https://github.com/Gooby0414/beam-miner/releases/latest | |
| Source code | https://github.com/Gooby0414/beam-miner | |

SHA-256 (v0.6.3):
```
782780d79fb7271b594da453dae167087519c90d5a3d8b063c87755fdf0865c2  BEAM-Miner-Setup.exe
2e5ebf299c2a7367f4444056a5448d70c22af0ca8a4fbd87cf93a0ce6b1fcd35  BEAM-Miner-mac-arm64.dmg
4f04e890a60f423c79f133d5724be22ce4c22224787ab0f506b890250a56e5da  BEAM-Miner-mac-x64.dmg
```

Releasing: `npm run ship`, commit + push, `npm run ship:mac`, `npm run release:github`. The last one uploads the stable names above, so the site's links never need editing. Installed copies update themselves (also while mining).

---

## 1. Download links

The GitHub release `v0.6.2` is published (2026-12-19).

| What | Link | Size |
|---|---|---|
| **One-click download (always latest)** | https://github.com/Gooby0414/beam-miner/releases/latest/download/BEAM-Miner-Setup.exe | 116 MB |
| Windows installer (recommended) | https://github.com/Gooby0414/beam-miner/releases/download/v0.6.2/BEAM-Miner-0.6.2-setup.exe | 116 MB |
| Windows portable (no install) | https://github.com/Gooby0414/beam-miner/releases/download/v0.6.2/BEAM-Miner-0.6.2-portable.exe | 106 MB |
| Checksums | https://github.com/Gooby0414/beam-miner/releases/download/v0.6.2/SHA256SUMS.txt | |
| Signature | https://github.com/Gooby0414/beam-miner/releases/download/v0.6.2/SHA256SUMS.txt.sig | |
| Always-latest page | https://github.com/Gooby0414/beam-miner/releases/latest | |
| Source code | https://github.com/Gooby0414/beam-miner | |

SHA-256:
```
14b849304778f09155a953639631cb27f2ecf8aa53fb3c0ce260ac0ab4000b30  BEAM-Miner-0.6.2-setup.exe
171c2c4464ee558a2462db3e923666fb48da299abbc2c400151e991ed1b8c813  BEAM-Miner-0.6.2-portable.exe
```

The site's Download button uses the one-click link above, so it never needs editing. Every future release must also upload a copy of the installer named `BEAM-Miner-Setup.exe`, or that link breaks. Installed copies update themselves.

---

## 2. Website copy

### Hero
**BEAM Miner**
Mine Bitcoin with the PC you already have.
Free and open source, with a 0% developer fee. Paid straight to your own BTC address.

[Download for Windows] (Windows 10/11, 64-bit) · macOS: Coming Soon

### Short description (meta/social, under 160 characters)
Free, open-source Windows miner that auto-switches to the best-paying algorithm and pays BTC to your own address. 0% developer fee.

### Feature blocks
- **Paid in Bitcoin, to you.** Paste the receiving address from Robinhood or any Bitcoin wallet. Payouts go straight there from the pools. BEAM never holds your coins.
- **Auto-switches for the best pay.** Your CPU and NVIDIA GPU are measured, then pointed at whatever pays the most right now. It rechecks every 15 minutes.
- **One account, set up once.** Sign in with your BTC address and a password the first time you open it. It remembers your PC, so you're not asked again.
- **See what you earn.** Pending and confirmed earnings, pay per day, and charts of speed, temperature and earnings over 24 hours, 7 days or 30 days.
- **BEAM Intelligence.** Ask questions about your setup in plain English (uses your own free Gemini key). It never changes a setting unless you click Apply.
- **Safe defaults.** Temperature limits, a thread cap and a memory reserve keep your PC usable and cool. Everything is editable.
- **Nothing hidden.** Every network connection is listed live in the app. No telemetry, no hidden mining, no remote control.

### How it works (3 steps)
1. **Download and install** BEAM Miner for Windows.
2. **Sign in once** with your BTC receiving address and a password you choose.
3. **Press Start.** The mining engines download and verify themselves, then BEAM Miner picks the best-paying work.

### Trust / security section
- **Open source** (GPL-3.0): every line is public on GitHub.
- **0% developer fee:** BEAM takes nothing. The mining engines (XMRig: 1% donation to its developers) and the pools charge their own fees, and the app lists them.
- **Signed updates:** each release is signed with BEAM's Ed25519 key, and the app refuses any update that isn't.
- **Verified engines:** mining engines come only from their official GitHub releases and are checked against pinned SHA-256 hashes.
- **Your password stays on your PC.** There's no BEAM server and no sign-up form. Your password becomes an encryption key stored with Windows encryption.
- **Never asks for:** seed phrases, private keys, or exchange logins.
- Report a security issue: contact@beamportal.dev or https://beamportal.dev/contact

### FAQ
**Is it free?** Yes. There's no developer fee and no subscription.

**Which Bitcoin address do I use?** Your BTC receiving address, for example the Bitcoin Receive address in Robinhood, or from any Bitcoin wallet. BEAM checks it for typos before mining.

**Why do I need to sign in?** Your account ties the app to the address you're paid to. You sign in once per PC and it remembers you. Nothing is sent to BEAM, because there is no BEAM server.

**I forgot my password.** Sign out, then sign in again with a new one. Your earnings are at the pools and are never affected.

**How much will I make?** It depends on your hardware and the market. The Profitability page shows a live estimate in sats and dollars per day, after fees and before electricity. Mining earnings are small and change daily, so don't expect income.

**When do I get paid?** The pools pay out when your balance reaches their minimum. The app shows how far along you are and an estimate of when.

**Windows says "Windows protected your PC".** BEAM Miner isn't code-signed with a paid certificate yet, so SmartScreen warns on first launch. Click **More info → Run anyway**. You can check the download against the SHA-256 above first.

**My antivirus flagged it.** Antivirus often flags mining engines (XMRig) because malware misuses them. BEAM only downloads them from their official releases and checks their SHA-256. The app offers to open Windows Security so you can add an exclusion for its engines folder, and you approve it yourself.

**Can I use it on more than one PC?** Today each PC works on its own: install it and sign in on each one. Seeing all your PCs together is in beta (Account → Link my other PCs).

**Mac?** Coming soon. No date yet.

**GPU support?** NVIDIA is supported and tested. AMD GPUs are detected but haven't been tested yet, and live AMD temperature readings aren't built.

### Requirements
Windows 10 or 11 (64-bit). Any modern CPU. An NVIDIA GPU is optional. About 600 MB of disk for the app and engines. A BTC receiving address.

### macOS card
**macOS: Coming Soon.** We're working on it. No release date yet.
(Don't add a fake download button or a date.)

---

## 3. Release notes (paste into the GitHub release)

**BEAM Miner 0.6.2: public preview for Windows**

Free, open-source Windows crypto miner. It auto-switches to the best-paying algorithm and pays BTC to your own receiving address. 0% developer fee.

What's in it:
- CPU (XMRig) and NVIDIA GPU mining with auto-switching for the best pay
- BTC payouts to any Bitcoin address (unMineable for CPU, zpool for GPU), or XMR via MoneroOcean
- Sign in once with your BTC address and a password, remembered per PC (no BEAM server)
- Earnings, Profitability and Analytics pages
- BEAM Intelligence (optional, your own Gemini key; never changes settings without your click)
- Safe defaults, a live network log, and signed self-updates

Downloads: use `BEAM-Miner-0.6.2-setup.exe` (or the portable `.exe`). Check them against `SHA256SUMS.txt`, which is signed with BEAM's Ed25519 key (`SHA256SUMS.txt.sig`; public key `release-key.pub.pem` in the repo).

Not code-signed yet: on first launch Windows SmartScreen shows a warning. Click More info → Run anyway.

Full changelog: CHANGELOG.md

---

## 4. Social posts

Short:
> BEAM Miner is out for Windows 🟡 Free, open source, 0% dev fee. It picks the best-paying algorithm for your PC and pays Bitcoin straight to your own address. beamportal.dev

Longer:
> I built a free Bitcoin miner for Windows. Paste your BTC address (Robinhood works), sign in once, press Start. It measures your CPU and GPU, switches to whatever pays the most, and shows your earnings live. Open source, no developer fee, no telemetry. Mac is coming soon. beamportal.dev

---

## 5. Honest claims checklist (don't advertise past these)
- Single PC per account for now. Multi-PC is beta and not advertised.
- Earnings are estimates. Never promise income.
- Not code-signed: mention the SmartScreen step.
- No independent security audit has been done. Don't claim one.
- macOS: "Coming Soon" only, with no date and no download.

---

## 6. Publishing the GitHub release (needed for the download links and auto-updates)

From `Projects\BeamMiner`, after `npm run ship`:
```
gh release create v0.6.2 dist/BEAM-Miner-0.6.2-setup.exe dist/BEAM-Miner-0.6.2-portable.exe dist/SHA256SUMS.txt dist/SHA256SUMS.txt.sig --repo Gooby0414/beam-miner --title "BEAM Miner 0.6.2" --notes-file docs/release-notes-0.6.2.md
```
