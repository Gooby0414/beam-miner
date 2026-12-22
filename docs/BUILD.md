# Building and verifying BEAM Miner

## Environment (what v0.1.0 was built with)
- Windows 11 x64
- Node.js 24.x (npm 11.x)
- Dependencies are pinned in `package.json` and `package-lock.json`

## Build from source
```powershell
git clone <repo-url>
cd BeamMiner
npm ci
node node_modules/electron/install.js   # fetches the Electron binary (checksum-verified by @electron/get)
npm test
npm run dist                            # dist/BEAM-Miner-<ver>-setup.exe and -portable.exe
npm run checksums                       # dist/SHA256SUMS.txt (+ .sig if the release key is present)
npm run -s sbom > dist/sbom.cdx.json
```
npm 11 blocks dependency install scripts by default. Only Electron's binary download is needed, and the second line runs it explicitly. `electron-winstaller`'s script is denied in `package.json` (`allowScripts`).

## Verify a download
```powershell
Get-FileHash .\BEAM-Miner-0.1.0-portable.exe -Algorithm SHA256
```
Compare with `SHA256SUMS.txt` on the GitHub release page. Then check that list's signature with BEAM's public key (`release-key.pub.pem` in the repo):
```powershell
node -e "const c=require('crypto'),f=require('fs');console.log(c.verify(null,f.readFileSync('SHA256SUMS.txt'),f.readFileSync('release-key.pub.pem'),Buffer.from(f.readFileSync('SHA256SUMS.txt.sig','utf8').trim(),'base64'))?'SIGNATURE OK':'SIGNATURE INVALID')"
```
GitHub's own CI test builds carry a build-provenance attestation. The released files don't, so check those with the signature above.

## Release (owner)
1. Bump `version` in package.json, update CHANGELOG.md, commit, tag `vX.Y.Z`.
2. `npm run dist`, then `npm run checksums` on the machine holding `~/.beam-miner/release-signing-key.pem`.
3. Upload to the GitHub release: `BEAM-Miner-X.Y.Z-setup.exe`, `BEAM-Miner-X.Y.Z-portable.exe`, `SHA256SUMS.txt`, `SHA256SUMS.txt.sig`. Installed apps pick it up within 6 hours.
4. Never commit or upload the private key. Back it up offline; losing it means users must install the next version by hand.

## Developer update channel (no publishing needed)
For the owner's own PC while there are no public releases:
1. Install once: `dist\BEAM-Miner-<ver>-setup.exe /S`.
2. In `%APPDATA%\BEAM Miner\settings.json`, set `"updates": { "autoCheck": true, "localFolder": "<repo>\\dist" }`.
3. After every change, run `npm run ship`. The installed app sees the new signed build within a minute, verifies it, and installs it when closed (or on "Restart and update").

Unsigned or tampered builds in that folder are refused exactly like bad GitHub releases.

## Reproducibility status
Electron and NSIS outputs include timestamps, so two builds are not yet bit-identical. Today you can rebuild from the tagged source and compare the `app.asar` contents. Making builds bit-identical is planned for Phase 6.
