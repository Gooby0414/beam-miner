# Multi-device and account (v0.5.0)

## What the user does
Account page → BTC receiving address + a password (8+ characters) → Sign in. Repeat on every PC with the same address and password. Optional: give each PC a name in Settings → This PC.

## How it works
- **Key:** `scrypt(password, "beam-miner-account:" + address, N=2^15)`, 32 bytes. Stored DPAPI-encrypted as `accountKey`; the password is discarded.
- **Discovery:** UDP broadcast on port 47821 every 5 min and at launch: `"BEAM1"` + account tag (HMAC of the key, 8 bytes) + address tag (SHA-256 of the address, 8 bytes) + sealed `{device id, name, port, time}`.
  - Same account tag → our PC. Same address tag but different account tag → "a PC with a different password" warning. Anything else is ignored.
- **Sync:** each PC runs an HTTP server on a random port. `POST /v1/sync` with an AES-256-GCM sealed body: the PC's record (name, worker, version, current algorithm/speed/pay per device, hardware model) plus history since what the peer already has (max 30 days). The reply is sealed the same way. Messages older than 10 minutes, unsealable or from removed PCs get 403. 4 MB limit.
- **Never in a message:** the address, the password, the key, any other secret.
- **Pool view:** zpool walletEx and unMineable workers endpoints, by address, show every worker mining to it, anywhere. Deduplicated by worker name against PCs synced over the network.

## Limits (said in the app)
- Without a server the password can't be checked against the address: a PC with a different password simply forms a separate group (and is flagged on the network).
- Pool data is public by address; no password can hide it.
- PCs outside the home network show pool data only (no temperatures, no history from that PC).
- Read-only: no PC can start, stop or change another. No remote actions exist.
