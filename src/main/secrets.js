// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 BEAM
//
// API keys (only the user's own Gemini key today) are encrypted with Electron safeStorage,
// which on Windows uses DPAPI: only this Windows user account can decrypt them.
// Keys never go to the UI process; the UI only learns whether a key is stored.
// BEAM Miner never asks for seed phrases, private keys or exchange logins, and has no field for them.

const fs = require('node:fs');

// ponytail: uses the sync safeStorage API, which Electron 45 marks deprecated; move to the async API before it is removed.
// Google issues more than one key format (classic "AIza..." and newer ones with dots and other symbols),
// so accept any printable ASCII without spaces. Spaces are refused so a seed phrase can't be saved here.
const KEY_PATTERN = /^[\x21-\x7E]{20,512}$/;

function createStore(file, safeStorage) {
  const read = () => {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch { return {}; }
    try { const d = JSON.parse(raw); return d && typeof d === 'object' && !Array.isArray(d) ? d : {}; } catch {
      try { fs.renameSync(file, `${file}.corrupt-${Date.now()}`); } catch { /* leave it */ } // keep the damaged file instead of overwriting it
      return {};
    }
  };
  const write = data => { fs.writeFileSync(`${file}.tmp`, JSON.stringify(data)); fs.renameSync(`${file}.tmp`, file); };

  return {
    has: name => Boolean(read()[name]),
    set(name, value) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error(`${process.platform === 'darwin' ? 'macOS Keychain' : 'Windows'} encryption is unavailable; key not saved.`);
      const v = String(value).trim();
      if (/\s/.test(v)) throw new Error('API keys have no spaces. If you pasted several words, that is not an API key (and never paste a seed phrase anywhere).');
      if (!KEY_PATTERN.test(v)) throw new Error('That does not look like an API key (expected 20 to 512 characters, no spaces).');
      write({ ...read(), [name]: safeStorage.encryptString(v).toString('base64') });
    },
    /** Main process only (used by the Gemini client in Phase 3). */
    get(name) {
      const enc = read()[name];
      if (!enc) return null;
      // Windows can't decrypt it after a password reset or a profile move: treat it as not saved instead of failing to start.
      try { return safeStorage.decryptString(Buffer.from(enc, 'base64')); } catch { return null; }
    },
    clear(name) { const d = read(); delete d[name]; write(d); },
  };
}

module.exports = { createStore, KEY_PATTERN };
