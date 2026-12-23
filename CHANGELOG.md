# Changelog

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versioning: SemVer.

## 0.6.11 (Windows and macOS): Auto leaves a coin that isn't working
- Fixed: if an algorithm kept crashing or showed no speed, Auto could stay on it for hours, because it still trusted the old good speed. It now leaves that algorithm out for 3 hours, mines the next best one, and says so.

## 0.6.10 (Windows and macOS): updates no longer freeze
- Fixed: on some PCs BEAM Miner froze while starting an update, because Windows checks the new installer first. The update now starts in the background.
- An update that was cut off before its installer started is tried again the next time you open the app, instead of a day later.

## 0.6.9 (Windows and macOS): leftover miners
- Fixed: after a graphics driver crash, SRBMiner restarted itself as a new process BEAM Miner didn't know about. Copies could pile up, use a lot of memory, and keep mining (to your own address) after Stop or after the app closed. SRBMiner can no longer restart itself; BEAM Miner does it, one copy at a time.
- BEAM Miner now ends any leftover miner from its own engines folder when it opens, before each start, on Stop and on close, and checks once a minute while it is open.
- A miner that shows no speed for 10 minutes is restarted.

## 0.6.8 (Windows and macOS): Electron update
- Updated Electron, the framework the app runs on, from 45.8.0 to 45.8.2, which brings the latest Chromium patches. Nothing else in the app changed.

## 0.6.7 (Windows and macOS): fourth security review fixes
From a fourth AI-agent security review (56 testers).
- Release checks: every file inside the app package is now compared one by one with this source, and nothing may be missing, extra, linked or hidden. A release is refused if the source folder holds files that aren't in the public repository.
- Mining: a miner that can't start now says why instead of showing "mining". Stop works while mining is still starting, and nothing can leave a second miner running. If a graphics card isn't found once, GPU mining stays on for next time. The auto-switch never mines an algorithm you skipped.
- Engines: installing and mining should work when your Windows user name has letters like é or Ł. A failed install shows the real reason.
- PC linking: PCs find each other again after a new router, on larger home networks, and right after sleep. After signing out and in, your other PCs send their history again. A captured message can't be replayed to another PC, and a slow or broken PC can't pile up work.
- Gemini key: an old key on one PC can't replace a newer one, and signing out removes the key from that PC. If someone else signs in on that computer, your history isn't shared with them.
- Updates: if an update can't start, the app keeps running and mining, and it doesn't retry in a loop. Slow connections no longer time out. On a Mac, other users can open the app after an update, and an update never replaces the app while it is open.
- macOS 13 (Ventura) or newer is now stated and checked: earlier versions said 12, but the app is built for 13.
- Worker names copied from your Mac's or device's name are replaced once with beam-xxxxxx, and clearing the Worker name box now really clears it.
- Opening the app again brings its window back from the tray. "Launch on login" works in the portable version. A damaged settings file is reported instead of silently reset.
- The Transparency page and documents now mention home-network linking and the engine developers' own fee connections.

## 0.6.6 (Windows and macOS): third security review fixes
From a third AI-agent security review.
- Release checks: Mac zips and disk images are accepted only in one exact layout (every byte accounted for, one partition, consistent file tables), every signature is recomputed, and Info.plist and package.json are compared in full. Windows installers now get the same kind of check: their contents must be official Electron plus this source.
- PC linking: replaying a captured message can't lock a real PC out, made-up device ids can't block syncing, and one PC's history can't push out another's. Nothing is sent to a PC outside your home network, and a reply must answer the exact request. A shared setting dated more than a minute ahead waits; shared temperature limits can't go below 70 °C.
- BEAM Intelligence: your other PCs are numbered instead of named, so computer names are never sent to Google.
- Worker names: if yours was still the computer's name (the default up to 0.6.4), it changes once to beam-xxxxxx, because pools show it publicly. You can type any name you like in the Start form.
- Mining engines: the list of allowed files is built into the app, reinstalling starts from an empty folder, and "Press Start again" now really reinstalls a changed engine. The engine files and payout login are checked again just after each launch.
- The app starts only with command-line switches it knows, ignores variables that change which certificates it trusts, and finds Windows' own tools without trusting variables. The huge-pages administrator step does the same.
- Updates: the downloaded file is copied to a private folder and checked there before it runs. The Mac installer script keeps the old app until the new one is in place.
- "Remove PC" now says plainly that a lost or hacked PC needs a new password on your other PCs.

## 0.6.5 (Windows and macOS): security retest fixes
From a second 14-agent security review.
- Mac releases: every file in the Mac app, zip and dmg is now checked against the official Electron release and this source before it's signed (before, only the app code was), so a tampered build machine can't slip code into everyone's update.
- Signed checksum lists now name their version, so an old signed release can't be served as a new one. The Mac updater checks the download again and verifies the app's signature before swapping it in.
- Mining engines and every DLL beside them are checked again right before each launch; a DLL added next to an engine is refused. Engines installed before 0.6.5 are downloaded and checked once more automatically.
- XMRig no longer reloads its config file if another program rewrites it while mining.
- Payout address: only the encrypted copy is trusted; if it's missing, the address on this PC has to be confirmed again, and a cancelled or failed sign-in no longer saves it.
- PC linking: a network counts as home only after a real two-way sync with your PC on it; fake PCs are limited (3 new per 10 minutes, unseen PCs forgotten after 30 days, total history capped at 64 MB); one PC can't flood the others; blocked PCs can't return with a capitalised id; announces no longer reveal the PC name's length.
- Shared settings from another PC can only lower temperature limits, never raise them, and can't make the auto-switch skip every algorithm. Sending data to Gemini is no longer shared: each PC decides.
- New default worker name is beam-xxxxxx instead of the computer's name (pools show worker names publicly). Existing names are kept.
- Packaged apps refuse debugging switches, close developer tools, and on macOS the View menu (with Developer Tools) is gone. Only the app's own page can call the app.
- Smaller fixes: full paths for tasklist and nvidia-smi, folder settings must be plain local paths, no DYLD_/LD_ variables passed to engines, leftover Mac update copies are removed, Transparency page lists every stored secret.

## 0.6.4 (Windows and macOS): security hardening
From a 14-agent security review. None of these could be reached by a stranger over the internet.
- The app refuses to start if its own code files were changed (Electron asar integrity), and Macs now use the hardened runtime, so other programs can't inject code into it.
- Mining engines are checked against hashes built into the app, not a file stored next to them.
- The payout address is also kept encrypted; editing settings.json alone can no longer change where mining pays without the confirmation dialog.
- Mining traffic to unMineable and MoneroOcean is encrypted (TLS), with the old port as a fallback. Pools use self-signed certificates, so this stops passive eavesdropping only, not an active attacker on the network.
- PC linking: no longer broadcasts anything derived from your address; after linking, a PC only announces itself on networks where it has met your other PCs; one device can't tie up the sync port; a PC whose clock runs ahead can't block your changes. New passwords need 14+ characters.
- Automatic updates are no longer a shared setting: another PC can't switch off this PC's updates.
- Mac updates put the old app back if an update can't be installed, instead of retrying in a loop.
- Releases: Mac builds are only signed after their code is checked against the source, and build actions are pinned to exact versions.

## 0.6.3 (Windows and macOS): first full release
- macOS is a full release: Mac builds are now in the main GitHub release next to Windows, with permanent download links (install.sh, Apple Silicon and Intel .dmg). Macs update from the main release.
- Linking your PCs is out of beta.
- MacBooks: the Mining page says up front that mining pauses on battery unless "Keep mining on battery power" is on.

## 0.6.2 (Windows and macOS)
- Updates now install while mining (a short restart, then mining resumes). Before, a PC that mined nonstop never restarted and so stayed on an old version.
- The Gemini key has its own timestamp: changing a setting on a PC without a key no longer removes the key from your other PCs.
- Settings re-reads the key status and shared settings each time you open it, so a key from another PC shows up without restarting.

## 0.6.1 (Windows and macOS)
- One account, one set of settings: your Gemini key and BEAM Intelligence's permission to read mining stats (plus temperature limits, skipped algorithms, notifications, auto-update and open-at-login) are shared by every PC signed in to the same account. Newest change wins. The key travels encrypted with your account password and is stored with each PC's own Windows/Keychain encryption. CPU threads and the PC's name stay per PC.
- Laptops: mining used to pause silently on battery (0 H/s). The app now says "Paused: on battery power", and Settings has "Keep mining on battery power" (off by default).
- Windows and macOS now share version numbers.

## 0.6.0
- macOS beta (Apple Silicon and Intel), from the rolling `mac-beta` release. Install with one Terminal line (`curl -fsSL https://github.com/Gooby0414/beam-miner/releases/download/mac-beta/install.sh | bash`), which checks the SHA-256, or the .dmg.
- On a Mac only XMRig runs (official macOS build for your chip, pinned SHA-256). SRBMiner and the NVIDIA CUDA plugin stay Windows-only: there are no Mac builds of them, and Mac GPUs have nothing that earns more than it costs.
- Apple Silicon mines on the performance cores by default, so the efficiency cores stay free for you.
- Macs update themselves from the same Ed25519-signed checksums as Windows; the new app is swapped in when BEAM Miner closes.
- Not notarized by Apple (no paid developer account), so the .dmg needs System Settings > Privacy & Security > Open Anyway the first time. The Terminal install doesn't.

## 0.5.3
- Dashboard: Estimated revenue (this PC's pay rate right now) and Confirmed rewards (lifetime, from the pools) now show real numbers. Removed the Build status card; recommendations are now short per-PC tips.

## 0.5.2
- Security fixes from an internal review (no known exploitation; nothing was released publicly before them):
  - Linking PCs (protocol v2): stronger password stretching, 12+ character passwords, rotating network tags, replay protection, home-network-only connections, size and count limits, and everything another PC sends is checked and trimmed. A removed PC's id can no longer point outside the app's own folder.
  - Changing the payout address now always needs a Windows confirmation showing the full address; the page itself can't change it.
  - Windows dialogs before the Windows Security exclusion prompt and the huge-pages admin prompt.
  - Downloaded updates are re-checked right before they run, and kept in the app's own folder.
  - Pool and price answers are sanity-checked (size, NaN, impossible amounts) before they reach the auto-switch or the never-goes-down lifetime total.
  - Damaged settings, key and earnings files are kept as `.corrupt-<time>` copies instead of being overwritten.
  - AI suggestions expire after 30 minutes; text from other PCs is treated as data, not instructions.
  - The packaged app can't be run as plain Node or with injected Node options.
- Linking other PCs is on by default again (switch it off per PC on the Account page). PCs signed in before 0.5.2 keep mining and stay signed in, but need to sign in again to link.
- CPU threads are capped to what the CPU has; temperature limits capped at 95 °C (CPU) and 90 °C (GPU). Removed the unused "max CPU %" and "RAM kept free" settings.

## 0.5.1
- Sign in once: the first time you open BEAM Miner it asks for your BTC receiving address and a password, then remembers this PC. Mining and the rest of the app unlock after that; signing out stops mining.
- Linking other PCs is now off by default (Account → Link my other PCs, beta). While it's off, BEAM Miner opens no network ports and Windows doesn't ask about network access.

## 0.5.0
- New Account page: sign in with your BTC receiving address plus a password you choose, on every PC you mine on, and see them all from any of them. No sign-up and no BEAM server; the password never leaves the PC (it becomes an encryption key stored with Windows encryption).
- PCs on the same home network find each other and share live status, temperatures and history, encrypted (AES-256-GCM) with that key. A PC that doesn't know the password can't read it or join, and is flagged. Remove a PC per device.
- PCs elsewhere still appear, from what zpool and unMineable report for your address (speed, algorithm, pay).
- Profitability lists every PC and totals across all of them. Analytics has a PC picker: All PCs (one line per PC) or any single PC.
- Each PC now mines under its own worker name by default (the PC name), so pools can tell your PCs apart.

## 0.4.1
- New Analytics page: time mining, estimated and confirmed earnings, pay rate per device, confirmed lifetime earnings, CPU and GPU speed (as % of usual, so slowdowns stand out), GPU temperature and time per algorithm, over 24 hours, 7 days or 30 days. Hover any chart for exact numbers.
- History is recorded every 5 minutes while the app is open, kept 90 days, and stays on this PC (history.jsonl in the app data folder). Nothing is uploaded.

## 0.3.6
- Bitcoin addresses are now checked with their real checksum (legacy 1..., 3..., bc1q... and Taproot bc1p...). A mistyped or cut-off address is refused before mining starts, so earnings can never go to an address nobody owns.
- Phase 4 finished: payouts to your Robinhood BTC address were already working. The planned Wallets tab (address book, wallet tracking) was dropped as unneeded.

## 0.3.5
- Engines look after themselves: Start downloads and SHA-256-verifies any missing engine, and after you have agreed to mine once, the app repairs a missing, quarantined or changed engine at launch by itself. The Download button only shows when something is actually missing.
- If antivirus blocks a fresh engine install, the Windows Security exclusion prompt opens by itself, once (you still approve it).

## 0.3.4
- Fixed: after clicking Apply on a BEAM Intelligence suggestion, Settings still showed the old value (the change was saved, the page just did not refresh).
- BEAM Intelligence now replies in a fixed format where suggestions are a required field, drops suggestions that would not change anything, and asks once more when a settings question comes back without one. 8 of 8 test runs of the same thread question gave an Apply card.

## 0.3.3
- BEAM Intelligence attaches an Apply button when it suggests a change, instead of only saying "you can change it here". When it can't, it says exactly where the setting is.
- Applying a CPU threads or CPU/GPU on-off suggestion while mining restarts mining with it right away, so you can see the effect.

## 0.3.2
- Fixed: BEAM Intelligence failed with "v.split is not a function" whenever it suggested a CPU-threads change. A suggestion that can't be shown no longer hides the answer.

## 0.3.1
- BEAM Intelligence answers in about 1-5 seconds instead of 1-2 minutes: it uses Gemini Flash-Lite (measured: under 1 s, same answers on mining questions; full Flash took 35-60 s and the newest was often overloaded). If one model is busy or out of quota, it tries the next one.
- Questions left: Google sends no quota numbers until a limit is hit. When it is, the app saves Google's exact daily limit for that model and shows how many free questions are left, resetting at midnight Pacific time.
- The Start form's "I understand" box stays ticked once you've ticked it, including after updates.
- Profitability: total per day, per month, and estimated days to the next zpool payout.

## 0.3.0
- BEAM Intelligence (Phase 3): ask Gemini about your mining, with your own free API key. If you allow it in Settings, it reads this PC's hashrates, auto-switch tables, earnings and hardware (never your address or key) and answers from those numbers. It can suggest a change (CPU threads, CPU/GPU on or off, algorithms the auto-switch skips) with an Apply button; nothing changes until you click it. Picks the newest stable Gemini Flash model your key can use, counts questions per day, explains when the free quota runs out.
- Profitability page: what each device mines now, sats and USD per day and month, where the pay rates come from, and which algorithms are excluded.
- Benchmarks are recorded once per check instead of every minute, so a short slowdown (a game, an update) can't drag a measured speed down and cause a bad switch.

## 0.2.19
- When the GPU is mining too, the CPU no longer mines RandomX: XMRig on all CPU threads halved the GPU's yescrypt speed (56 to about 28 kH/s), which cost far more than RandomX earned. The CPU stays on SRBMiner algorithms instead.

## 0.2.18
- Lifetime earned never goes down: it counts confirmed coins only. zpool's not-yet-exchanged estimate is shown next to it as "being confirmed".

## 0.2.17
- Closing the window while mining keeps mining in the system tray (gold ring icon, "still mining" notice). Right-click the icon to stop.
- Mining resumes by itself when the app reopens after an update (or any close while mining).
- The huge pages row shows its state: off, allowed (sign out to finish), or on.
- Lifetime earnings = waiting + paid. It no longer keeps the highest zpool estimate seen; the detail line shows how much of zpool's balance is still an estimate.

## [Unreleased]

## [0.2.16] - 2026-12-17
### Added
- CPU auto-switch for BTC payouts: RandomX through unMineable (priced from the Monero network's live difficulty, reward and XMR/BTC price) vs zpool CPU algorithms through SRBMiner-MULTI (yescrypt, minotaurx, yespower variants, rinhash), using your CPU's measured hashrate. Same 10% switch margin and 15-minute rechecks as the GPU.
### Changed
- The Mining page's auto-switch card shows the CPU and GPU tables. Earnings sources are named by pool (unMineable for RandomX, zpool for everything else).
### Fixed
- SRBMiner's stats API is never turned on: it listens on every network interface. Stats come from its log file instead.

## [0.2.15] - 2026-12-17
### Added
- GPU auto-switch for BTC payouts: mines whichever zpool algorithm pays the most for your card (real 24 h pay times your GPU's measured hashrate, after pool and engine fees), rechecks every 15 minutes, and switches only for 10%+ more. Algorithms not yet measured on your card are mined for 5 minutes first. The Mining page shows the table and the reason.
- SRBMiner-MULTI 3.9.8 as an optional second GPU engine (evrprogpow, meowpow, yescrypt), from its official GitHub release with SHA-256 pinned. Closed source, 0.85% fee, never run as admin, MSR tweaks off. Without it the GPU still mines KawPow with XMRig.

## [0.2.14] - 2026-12-17
### Added
- Earnings card on the Mining page: lifetime earned, waiting to be paid, already paid, and progress to the next payout, in BTC or XMR and USD. Read from the pools' public APIs by receiving address. Totals are saved in `earnings.json` in the app data folder, which updates never touch, and the lifetime total never goes backwards.
### Fixed
- "Turn on huge pages" now waits for the Windows admin prompt and reports the result (done, declined or failed). If the prompt is hidden, the app points to the flashing shield on the taskbar.

## [0.2.13] - 2026-12-17
### Changed
- BTC CPU mining is back on RandomX through unMineable. Measured live, it earns about 2.4 times what GhostRider on zpool did on an i9-14900F. GPU BTC stays on zpool (KawPow).
### Added
- One-click huge pages: grants Windows "Lock pages in memory" to your account only, after an admin prompt you approve, then a sign-out and back in. RandomX on an i9-14900F is stuck around 6 kH/s without huge pages.

## [0.2.12] - 2026-12-17
### Changed
- BTC payouts now go through zpool for both CPU and GPU, into one balance. There's no account; BTC is paid daily once the balance passes 0.00075, with a 1% fee. The GPU mines KawPow and the CPU mines GhostRider. Tested live: about 37 MH/s plus 2.5 kH/s, shares accepted. unMineable no longer offers KawPow, and NiceHash only pays to NiceHash account addresses.
### Added
- `engines.folder` in settings.json moves the engines and mining files, for example into a folder already excluded from antivirus. It isn't settable from the UI.

## [0.2.7] to [0.2.11] - 2026-12-17
### Fixed
- The app looked like it crashed while updating: at launch it closed silently to install an update, and reopening it mid-install got it closed again. It now shows an "Updating BEAM Miner" notice first and reopens by itself as the new version.
- The Dashboard still said mining engines arrive in Phase 2. Its Mining and Hashrate cards are now live.
### Added
- beam.log next to settings.json: plain-text start, update, quit and crash events (no addresses or keys), for diagnosing reports like this one.

## [0.2.6] - 2026-12-17
### Added
- NVIDIA GPU mining through XMRig's official CUDA plugin 6.22.1 (GPL-3.0, CUDA 12.9 build). It's downloaded on demand with its SHA-256 pinned, and mines KawPow on MoneroOcean, paid in XMR. Tested on an RTX 4070 Ti SUPER at about 38 MH/s, 284 W.
- CPU and GPU switches on the Mining page. Each runs as its own visible xmrig.exe with its own stats, output and crash restarts.
- GPU temperature guard: GPU mining stops above the GPU limit in Settings.
### Notes
- GPU payout to BTC isn't possible yet: unMineable no longer runs KawPow (kp.unmineable.com stopped resolving). A BTC address mines with the CPU only.

## [0.2.3] - 2026-12-17
### Added
- CPU mining (Phase 2, first part). XMRig 6.27.0 is downloaded on demand from its official GitHub release and checked against its published SHA-256 before extraction. Its exe hash is re-checked before every start.
- Payout to a receiving address only: XMR through MoneroOcean (0% fee) or BTC through unMineable (1% fee, works with a Robinhood BTC deposit address). The pool is picked from the address format.
- Mining page: consent checkbox, live hashrate, shares, pool and XMRig output. A topbar pill shows when mining is on.
- XMRig runs as a visible xmrig.exe at below-normal priority. Its local stats API is bound to 127.0.0.1 with a random token. It restarts after crashes (gives up after 5 in 10 minutes), stops when the app closes, and stops above the CPU temperature limit where Windows reports it. Windows is kept from sleeping while mining.
- Antivirus handling: if Windows Security quarantines XMRig, the app says so plainly and offers to exclude only the engine folder (Windows admin prompt).

## [0.2.2] - 2026-12-16
- Test build to prove the hands-free update path (0.2.1 updated itself to 0.2.2 on close).

## [0.2.1] - 2026-12-16
### Added
- Verified updates install automatically when you close the app (no clicks); "Restart and update" still works for an immediate update.
- Developer update channel: `updates.localFolder` in settings.json points the app at a local build folder. Same Ed25519 signature and SHA-256 checks as GitHub; checked every minute. Not settable from the UI.
- `npm run ship`: test, bump the patch version, build, and sign in one command.
### Fixed
- Garbled characters in the app (middle dots, degree signs, dashes and ellipses showed as junk) from a bad text-encoding round-trip in v0.2.0; a test now guards against it.

### Changed
- Phase numbers match the public roadmap: Profitability + Intelligence = 3, Wallets & Payouts = 4, Advanced = 5, Windows release = 6, macOS = 7.

## [0.2.0] - 2026-12-16
### Added
- Signed auto-update: checks the official GitHub releases, verifies an Ed25519 signature over SHA256SUMS.txt and the SHA-256 of the download, then installs silently and relaunches. Portable builds download the new exe next to the old one.
- `net.js`: single main-process network client with an HTTPS host allowlist and logging.
- Per-PC device identity (random ID, editable name) in Settings → This PC.
- Docs: multi-device and optional accounts design, macOS release plan.
- Security contact: contact@beamportal.dev / beamportal.dev/contact.

### Changed
- Black and gold theme matching beamportal.dev, bundled Geist font.
- Recommendations name your CPU and explain that Monero is the coin and RandomX the algorithm.

### Fixed
- Gemini keys in newer Google AI Studio formats (with dots) were rejected.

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
