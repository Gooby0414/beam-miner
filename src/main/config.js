// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 BEAM
//
// Settings: a plain JSON file in the user's app-data folder, readable by the user.
// Every value is checked against SCHEMA; unknown keys and out-of-range values are dropped,
// so a hand-edited or tampered file can never push the app outside safe limits.

const fs = require('node:fs');

// path -> rule. `def` is the default.
const SCHEMA = {
  'firstRunComplete': { type: 'boolean', def: false },
  'limits.cpuThreads': { type: 'int', min: 1, max: 1024, def: null, nullable: true }, // null = recommended; capped to the CPU's threads at Start
  'limits.cpuMaxTempC': { type: 'int', min: 50, max: 95, def: 85 },
  'limits.gpuMaxTempC': { type: 'int', min: 50, max: 90, def: 80 },
  'privacy.aiShareMiningData': { type: 'boolean', def: false },
  'autoswitch.exclude': { type: 'string', maxLength: 300, def: null, nullable: true }, // comma-separated algorithms the auto-switch skips
  'startup.launchOnLogin': { type: 'boolean', def: false },
  'notifications.enabled': { type: 'boolean', def: true },
  'updates.autoCheck': { type: 'boolean', def: true },
  // Developer channel: a local build folder (signed builds only). Set in settings.json, not from the UI.
  'updates.localFolder': { type: 'string', maxLength: 260, def: null, nullable: true, readonly: true },
  'engines.folder': { type: 'string', maxLength: 260, def: null, nullable: true, readonly: true }, // set in settings.json only
  'mining.address': { type: 'string', maxLength: 128, def: null, nullable: true }, // receiving address only
  'mining.worker': { type: 'string', maxLength: 32, def: null, nullable: true },
  'mining.useCpu': { type: 'boolean', def: true },
  'mining.useGpu': { type: 'boolean', def: true },
  'mining.onBattery': { type: 'boolean', def: false }, // laptops: XMRig pauses on battery unless this is on (per PC)
  'mining.running': { type: 'boolean', def: false },
  'mining.consented': { type: 'boolean', def: false }, // the Start form's "I understand" box, ticked once // so mining resumes after an update restart
  'device.name': { type: 'string', maxLength: 64, def: null, nullable: true },
  'device.id': { type: 'uuid', def: null, nullable: true, readonly: true }, // set once by the app
};

function get(obj, path) { return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj); }
function set(obj, path, val) {
  const keys = path.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) o = o[k] ??= {};
  o[keys.at(-1)] = val;
}

function check(rule, v) {
  if (v === null && rule.nullable) return true;
  if (rule.type === 'boolean') return typeof v === 'boolean';
  if (rule.type === 'int') return Number.isInteger(v) && v >= rule.min && v <= rule.max;
  if (rule.type === 'string') return typeof v === 'string' && v.trim().length > 0 && v.length <= rule.maxLength && !/[\u0000-\u001f]/.test(v);
  if (rule.type === 'uuid') return typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
  return false;
}

function defaults() {
  const out = {};
  for (const [p, r] of Object.entries(SCHEMA)) set(out, p, r.def);
  return out;
}

/** Full config from any input; invalid values fall back to defaults. Returns {config, rejected}. */
function sanitize(input) {
  const config = defaults();
  const rejected = [];
  for (const [p, r] of Object.entries(SCHEMA)) {
    const v = get(input, p);
    if (v === undefined) continue;
    if (check(r, v)) set(config, p, v); else rejected.push(p);
  }
  return { config, rejected };
}

/** Apply a partial update from the UI. Throws on any invalid or unknown key. */
function applyPatch(current, patch) {
  const next = structuredClone(current);
  for (const [p, v] of Object.entries(patch)) {
    const r = SCHEMA[p];
    if (!r || r.readonly) throw new Error(`Unknown setting: ${p}`);
    if (!check(r, v)) throw new Error(`Invalid value for ${p}`);
    set(next, p, v);
  }
  return next;
}

/** onBad(copy): the file couldn't be read as settings; it was copied aside and the defaults are used. */
function load(file, onBad = () => {}) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return defaults(); }
  try {
    return sanitize(JSON.parse(raw.replace(/^\ufeff/, ''))).config;
  } catch {
    const copy = `${file}.corrupt-${Date.now()}`;
    fs.copyFileSync(file, copy); // keep the bad file for the user to inspect
    onBad(copy);
    return defaults();
  }
}

/** Atomic write: a crash mid-save never leaves a half-written file. */
function save(file, config) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2));
  fs.renameSync(tmp, file);
}

module.exports = { SCHEMA, defaults, sanitize, applyPatch, load, save };
