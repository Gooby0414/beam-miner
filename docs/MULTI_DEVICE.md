# Multi-device and account (protocol v2, since v0.5.2)

## What the user does
Account page → BTC receiving address + a password (14+ characters) → Sign in. Repeat on every PC with the same address and password. Linking is on by default (Account → Link my other PCs, beta) and can be switched off per PC. Optional: give each PC a name in Settings → This PC.

## How it works
- **Key:** `scrypt(password, "beam-miner-account:" + address, N=2^17, r=8, p=1)` (about 128 MB, a few hundred ms), 32 bytes, stored DPAPI-encrypted as `accountKey`; the password is discarded. HKDF-SHA256 splits it into an encryption key and a discovery-tag key.
- **Password rules:** 14+ characters, at least two kinds of character (or 20+ characters), no very common passwords, not the address. Offline guessing from a captured packet is possible for any password-derived key; length plus the expensive scrypt is the defence.
- **Discovery:** UDP broadcast on port 47821 every 30 s and at launch: `"BEAM2"` + account tag (HMAC of the tag key and the 10-minute time bucket, 8 bytes) + address tag (SHA-256 of the address and the time bucket, 8 bytes) + sealed `{device id, name, port, time}`. Both tags change every 10 minutes, so a PC can't be tracked between networks by a fixed tag.
  - Same account tag → our PC. Same address tag but different account tag → "a PC with a different password" warning. Anything else is ignored.
- **Sync:** each PC runs an HTTP server on a random port, answering only home-network and link-local addresses. `POST /v1/sync` with an AES-256-GCM sealed body: the PC's record (name, worker, version, current algorithm/speed/pay per device, hardware model) plus history since what the peer already has (max 30 days, max 9000 samples, no pool reports). The reply is sealed the same way.
- **Refused (403, no detail):** anything that doesn't decrypt, has no time or a time more than 10 minutes off, is a replay of a message already seen, comes from a removed PC, or names a device id that isn't a UUID. 2 MB body limit, 8 connections, short timeouts, at most 32 linked PCs, 8 MB stored history per PC.
- **Everything a peer sends is cleaned** before it's stored or shown: names cut to 64 characters with control and direction-override characters removed, worker names `[A-Za-z0-9_-]{1,32}`, numbers must be finite and in range, sample times can't be in the future.
- **Shared settings (since 0.6.1):** each sync also carries the account-wide settings (BEAM Intelligence may read mining stats, temperature limits, skipped algorithms, notifications, auto-update, open at login) and the user's Gemini API key, with a timestamp. The newest change wins; a timestamp more than 10 minutes in the future is ignored. Incoming values go through the same checks as a change made on that PC, and the Gemini key goes straight into that PC's DPAPI/Keychain store, never into account.json or peer files. CPU threads, CPU/GPU choice, battery mining and the PC name stay per PC.
- **Never in a message:** the address, the password, the account key, any secret other than the Gemini key above.
- **Pool view:** zpool walletEx and unMineable workers endpoints, by address, show every worker mining to it, anywhere. Only worker names BEAM could have set are shown; deduplicated by worker name against PCs synced over the network.
- **Accounts from before v0.5.2** stay signed in and keep mining, but can't link until the user signs in again (the app says so).

## Limits (said in the app)
- Without a server the password can't be checked against the address: a PC with a different password simply forms a separate group (and is flagged on the network).
- Pool data is public by address; no password can hide it.
- PCs outside the home network show pool data only (no temperatures, no history from that PC).
- No PC can start or stop mining on another, change its payout address, or switch off its updates. Since 0.6.1 the shared settings (AI data sharing, temperature limits, algorithm exclusions, notifications, launch at login) and the Gemini key do sync between your PCs, so anyone who knows your account password and is on your home network can change those. No remote commands exist.
