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
npm run checksums                       # dist/SHA256SUMS.txt
npm run sbom > dist/sbom.cdx.json
```
npm 11 blocks dependency install scripts by default. Only Electron's binary download is needed, and the second line runs it explicitly. `electron-winstaller`'s script is denied in `package.json` (`allowScripts`).

## Verify a download
```powershell
Get-FileHash .\BEAM-Miner-0.1.0-portable.exe -Algorithm SHA256
```
Compare with `SHA256SUMS.txt` on the GitHub release page.

## Reproducibility status
Electron and NSIS outputs include timestamps, so two builds are not yet bit-identical. Today you can rebuild from the tagged source and compare the `app.asar` contents. Making builds bit-identical is planned for Phase 7.
