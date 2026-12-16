# Contributing

Thanks for helping. The owner (BEAM) has final say on direction, roadmap, branding and releases.

## Ground rules (not negotiable)
- No developer fees, hidden wallets, pool redirection, or revenue sharing, ever.
- No telemetry unless it's opt-in, documented, and approved by the owner.
- No remote access, remote commands, or hidden processes.
- Never ask for seed phrases, private keys, or exchange credentials.
- Every new network destination must be added to `docs/TRANSPARENCY.md` in the same PR.
- New dependencies need a reason in the PR (licence, maintenance, size, alternatives). Prefer none.
- Don't build UI for features that don't work; mark them unfinished.

## Workflow
1. Open an issue first for anything bigger than a small fix.
2. `npm ci`, `node node_modules/electron/install.js`, `npm test`.
3. Keep PRs small, add a test for new logic (`test/*.test.js`, `node:test`).
4. Add a line to `CHANGELOG.md` under *Unreleased*.
5. Sign your commits off (`git commit -s`) to confirm you can contribute the code under GPL-3.0-or-later.

## Code style
Plain JavaScript, no build step, `// SPDX-License-Identifier: GPL-3.0-or-later` header on new files. Renderer code uses `textContent`, never `innerHTML`, for data.
