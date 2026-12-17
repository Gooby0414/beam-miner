# Multi-device and optional accounts: design

Status: **design only**, except the per-PC device identity (implemented in v0.2.0). Nothing here may delay the standalone Windows release.

## Principles
1. **Standalone first.** Every install mines, monitors and protects itself with no network service, no account, and no other PC. Multi-device is a layer on top that the mining engine never depends on.
2. **Monitoring, not control.** Other devices and the account service can *read* stats. Changing a device's mining is done on that device. Any future remote control is a separate, opt-in feature: per-device approval, a narrow allowlisted command set (start/stop/pause, never shell), signed requests, and an audit log on the target PC.
3. **No crypto secrets anywhere.** Not on the server, not in sync, not on disk: no seed phrases, private keys, exchange passwords, Robinhood logins, or browser sessions. Public receiving addresses only. A BEAM account grants no access to anyone's crypto.
4. **Secrets stay on their PC.** Device credentials and Gemini keys never sync. They are protected by OS storage (DPAPI on Windows, Keychain on macOS).
5. **Standards and maintained libraries, no home-made crypto.**

## Layers

```
 Engine + guard (per PC, always local)          ← exists / Phase 2
   │ emits stats snapshots (versioned JSON)
 Device identity (UUID + name)                  ← implemented v0.2.0
   │
 ├─ A. LAN view (no account)                    ← after Windows release
 └─ B. Optional BEAM account (cloud or self-host) ← after the Windows release
```

The stats snapshot is the contract between layers. It's produced by the engine supervisor no matter who reads it, so A and B can be added without touching mining code.

## A. Local network (no account)

- **Off by default.** Enabled per device in Settings. Today the app listens on **no ports**.
- Discovery: mDNS/DNS-SD (`_beam-miner._tcp`) on the local subnet only. A discovered device is just a name until paired.
- Pairing: device B shows a 6-digit code plus a QR code, valid for 2 minutes and single use. The user enters it on device A. Both sides then exchange Ed25519 public keys and pin them (trust on first use, confirmed by the user). No code means no pairing; unknown devices are never auto-accepted.
- Transport: TLS with pinned self-signed certificates bound to those keys. Read-only endpoints: `GET /stats`, `GET /hardware`. No write endpoints.
- Offline handling: devices show *online / stale (last seen …) / offline*. Combined totals say which devices are included, and stale data is never counted as live.
- Comparison view: hashrate per watt, net profit per device from each device's own measured data.

## B. Optional BEAM account

### Authentication
- **Passkeys (WebAuthn)** as the primary sign-in. Candidate library: SimpleWebAuthn (MIT, maintained). Passwords are avoided entirely if possible.
- **Device credentials:** each PC generates an Ed25519 key pair; the private key never leaves the PC (OS-encrypted). The server stores only the public key. API calls are signed per request with a timestamp and nonce, in the style of DPoP (RFC 9449), so a stolen access token alone is useless.
- **Pairing a new PC:** modelled on the OAuth 2.0 Device Authorization Grant (RFC 8628). The new PC shows a short code / QR (10 minutes, single use, rate-limited). The user approves it from a signed-in device or with a passkey. The approval screen shows the device name, OS and location hint. Never automatic.
- **Recovery:** a printed recovery key generated at sign-up, plus multiple passkeys. Optional TOTP as a second factor for recovery.
- **Sessions:** a list of active devices and sessions with *revoke*. Revoking deletes the device's public key server-side so it can't call the API at all.
- **Abuse protection:** per-IP and per-account rate limits, exponential backoff on pairing and recovery, alerts on new devices, no account enumeration.

### Sync (least privilege)
| Synced | Never synced |
|---|---|
| Device names, registration status | Device private keys |
| Mining configurations (opt-in per item) | Gemini or other API keys |
| Public receiving addresses | Seeds, private keys, exchange logins, cookies |
| Stats and history | Raw logs with file paths (unless the user shares them) |
| Preferences | |

- TLS 1.3 in transit, encryption at rest on the server.
- **End-to-end encryption for configs and addresses:** an account key (XChaCha20-Poly1305 via libsodium) is wrapped to each device's X25519 key. The server stores ciphertext only. Stats may be server-readable so the web dashboard works; this is a user setting.
- Conflict rule: device-local settings (limits, thermal caps) always win over synced templates.

### Backend
- A small, open-source, **self-hostable** service (Node + Postgres, or SQLite for self-hosting). The official instance is optional and the app works fully when it's down.
- The server cannot push commands, binaries, or configuration that runs without the user approving it on the device.
- Audit log of account events, visible to the user.

## What exists today (v0.2.0)
- `device.id`: a random UUID created once per install, read-only from the UI.
- `device.name`: editable, defaults to the Windows computer name.
- Both are stored locally only and sent nowhere.
