#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# BEAM Miner for macOS, one-line install:
#   curl -fsSL https://github.com/Gooby0414/beam-miner/releases/latest/download/install.sh | bash
# Downloads the build for this Mac's chip from the official GitHub release, checks its SHA-256
# against the release's checksum list, installs it into Applications and opens it.
# Installed copies then update themselves (Ed25519-signed updates only).
set -euo pipefail

REL="https://github.com/Gooby0414/beam-miner/releases/latest/download"
[ "$(sw_vers -productVersion | cut -d. -f1)" -ge 13 ] || { echo "BEAM Miner needs macOS 13 (Ventura) or newer; this Mac has $(sw_vers -productVersion)." >&2; exit 1; }
case "$(uname -m)" in
  arm64) ARCH=arm64 ;;
  x86_64) ARCH=x64; [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" != 1 ] || ARCH=arm64 ;; # Apple chip, Terminal running in Rosetta
  *) echo "This Mac's chip ($(uname -m)) isn't supported." >&2; exit 1 ;;
esac

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "BEAM Miner: getting the latest build for $([ "$ARCH" = arm64 ] && echo 'Apple Silicon' || echo 'Intel')..."
curl -fsSL "$REL/SHA256SUMS.txt" -o "$TMP/sums"
LINE="$(grep -E "^[0-9a-f]{64} [ *]?BEAM-Miner-[0-9]+\.[0-9]+\.[0-9]+-mac-$ARCH\.zip$" "$TMP/sums" | tail -n 1 || true)"
[ -n "$LINE" ] || { echo "No macOS build for this chip in the release yet." >&2; exit 1; }
WANT="${LINE%% *}"
NAME="${LINE##* }"; NAME="${NAME#\*}"

curl -fL --progress-bar "$REL/$NAME" -o "$TMP/app.zip"
GOT="$(shasum -a 256 "$TMP/app.zip" | cut -d' ' -f1)"
[ "$GOT" = "$WANT" ] || { echo "The download doesn't match its published SHA-256. Nothing was installed." >&2; exit 1; }

/usr/bin/ditto -x -k "$TMP/app.zip" "$TMP/x"
[ -d "$TMP/x/BEAM Miner.app" ] || { echo "The download is missing the app." >&2; exit 1; }

DEST="/Applications"
[ -w "$DEST" ] || { DEST="$HOME/Applications"; mkdir -p "$DEST"; }

if pgrep -xq "BEAM Miner"; then
  echo "Closing the running BEAM Miner..."
  osascript -e 'quit app "BEAM Miner"' >/dev/null 2>&1 || true
  for _ in $(seq 1 20); do pgrep -xq "BEAM Miner" || break; sleep 0.5; done
fi

# Keep the old copy until the new one is in place, so a failed copy never leaves you without the app.
OLD="$TMP/old.app"
[ ! -e "$DEST/BEAM Miner.app" ] || mv "$DEST/BEAM Miner.app" "$OLD" || {
  echo "Could not replace $DEST/BEAM Miner.app. If another account on this Mac installed it, run this from that account." >&2; exit 1; }
if ! mv "$TMP/x/BEAM Miner.app" "$DEST/"; then
  rm -rf "$DEST/BEAM Miner.app"
  [ ! -e "$OLD" ] || mv "$OLD" "$DEST/BEAM Miner.app"
  echo "Could not copy the app to $DEST. Nothing was changed." >&2; exit 1
fi
xattr -dr com.apple.quarantine "$DEST/BEAM Miner.app" 2>/dev/null || true

echo "Installed ${NAME%.zip} to $DEST. Opening it..."
open "$DEST/BEAM Miner.app"
