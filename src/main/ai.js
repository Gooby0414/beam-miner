// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 BEAM
//
// BEAM Intelligence: Gemini with the user's own API key. It reads a snapshot of this PC's mining
// numbers only when the user allows it in Settings. It can't do anything itself: its one tool,
// propose_setting_change, makes a suggestion the user applies with a click (validated in main.js).
// The key goes in a header, never in the URL, so it never shows up in the network log.

const fs = require('node:fs');
const path = require('node:path');
const net = require('./net');

const API = 'https://generativelanguage.googleapis.com/v1beta';
const PROPOSABLE = ['limits.cpuThreads', 'mining.useCpu', 'mining.useGpu', 'autoswitch.exclude'];

const SYSTEM = `You are BEAM Intelligence, the assistant inside BEAM Miner, a free open-source Windows crypto-mining app.
How the app works: the user is paid in BTC to their own receiving address. Every 15 minutes the auto-switch ranks the
algorithms each device can mine by zpool's real payouts over the last 24 hours (RandomX on the CPU: the Monero network's
current reward, paid through unMineable) multiplied by this PC's measured hashrate, after pool and miner fees. It only
switches for 10% or more. Unmeasured algorithms are mined for about 5 minutes first to measure them. When the GPU is
mining, the CPU skips RandomX because it was measured to halve the GPU's speed. Estimates don't subtract electricity.
zpool and unMineable both pay out at 0.00075 BTC.
Rules:
- Use only numbers from the snapshot. If something isn't there, say you don't have it. Never invent pay rates.
- Be short and plain: lead with the answer, give sats/day and USD where it helps, no hype, no price predictions.
- You can't run commands, start or stop mining, or move money. To suggest a change, call propose_setting_change;
  nothing changes until the user clicks Apply. autoswitch.exclude takes comma-separated algorithm names from the
  ranking tables and stops the auto-switch from picking them; an empty value clears it.
- Never ask for or accept seed phrases, private keys, passwords or exchange logins.`;

const TOOLS = [{ functionDeclarations: [{
  name: 'propose_setting_change',
  description: 'Suggest one BEAM Miner setting change. The user sees it with an Apply button; nothing changes until they click it.',
  parameters: { type: 'OBJECT', properties: {
    setting: { type: 'STRING', enum: PROPOSABLE },
    value: { type: 'STRING', description: 'limits.cpuThreads: a whole number. mining.useCpu / mining.useGpu: true or false. autoswitch.exclude: comma-separated algorithm names, or empty to clear.' },
    reason: { type: 'STRING', description: 'One sentence, with the numbers behind it.' },
  }, required: ['setting', 'value', 'reason'] },
}] }];

/** Gemini's string value -> the typed setting value, or { error }. Final range checks happen in config.applyPatch. */
function normalize({ setting, value }, knownAlgos) {
  const v = String(value ?? '').trim();
  if (setting === 'limits.cpuThreads') return /^\d+$/.test(v) ? { value: Number(v) } : { error: `Not a whole number: ${v}` };
  if (setting === 'mining.useCpu' || setting === 'mining.useGpu') return v === 'true' || v === 'false' ? { value: v === 'true' } : { error: `Expected true or false: ${v}` };
  if (setting === 'autoswitch.exclude') {
    const known = new Map(knownAlgos.map(a => [a.toLowerCase(), a]));
    const names = [...new Set(v.split(',').map(s => s.trim().toLowerCase()).filter(Boolean))];
    const bad = names.filter(n => !known.has(n));
    if (bad.length) return { error: `Unknown algorithm: ${bad.join(', ')}` };
    return { value: names.length ? names.map(n => known.get(n)).join(',') : null };
  }
  return { error: `BEAM Intelligence can't change ${setting}.` };
}

function createAdvisor({ dataDir, getKey }) {
  const usageFile = path.join(dataDir, 'ai-usage.json');
  let model = null;

  const today = () => new Date().toISOString().slice(0, 10);
  function usage() {
    try { const u = JSON.parse(fs.readFileSync(usageFile, 'utf8')); if (u.date === today()) return u; } catch { /* first use */ }
    return { date: today(), requests: 0, tokens: 0 };
  }
  function count(tokens) {
    const u = usage();
    fs.writeFileSync(usageFile, JSON.stringify({ ...u, requests: u.requests + 1, tokens: u.tokens + (Number(tokens) || 0) }));
  }

  async function call(url, key, body, purpose) {
    const res = await net.request(url, { purpose, accept: 'application/json', timeoutMs: 60000, method: body ? 'POST' : 'GET',
      headers: { 'x-goog-api-key': key, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    if (res.status === 429) throw new Error('Gemini\'s free quota is used up for now (Google answered 429). Try again in a minute, or tomorrow if it\'s the daily limit.');
    if ([400, 401, 403].includes(res.status)) {
      const msg = (await res.json().catch(() => null))?.error?.message || '';
      throw new Error(/api key/i.test(msg) ? 'Google rejected the Gemini API key. Check it in Settings.' : `Gemini refused the request: ${msg || res.status}`);
    }
    if (!res.ok) throw new Error(`Gemini answered ${res.status}. Try again in a bit.`);
    return res.json();
  }

  /** Newest stable Flash model this key can use (free tier). Falls back to Google's "latest Flash" alias. */
  async function pickModel(key) {
    if (model) return model;
    try {
      const list = await call(`${API}/models?pageSize=200`, key, null, 'Gemini: which models your key can use');
      const ver = n => Number(n.match(/gemini-(\d+(?:\.\d+)?)/)?.[1] ?? 0);
      const ok = (list.models || []).map(m => m.name.replace(/^models\//, ''))
        .filter(n => /^gemini-\d+(\.\d+)?-flash$/.test(n))
        .sort((a, b) => ver(b) - ver(a));
      model = ok[0] || 'gemini-flash-latest';
    } catch (err) {
      if (/key|quota/i.test(err.message)) throw err;
      model = 'gemini-flash-latest';
    }
    return model;
  }

  /**
   * history: [{ role: 'user'|'model', text }] (earlier turns), snapshot: object or null (no consent).
   * Resolves { text, proposals: [{ setting, value, reason }], model }.
   */
  async function ask(question, history, snapshot) {
    const key = getKey();
    if (!key) throw new Error('Add your Gemini API key in Settings first (free at aistudio.google.com).');
    const q = String(question || '').trim().slice(0, 2000);
    if (!q) throw new Error('Type a question first.');
    const turns = (Array.isArray(history) ? history : []).slice(-12)
      .filter(t => (t?.role === 'user' || t?.role === 'model') && typeof t.text === 'string')
      .map(t => ({ role: t.role, parts: [{ text: t.text.slice(0, 4000) }] }));
    const context = snapshot
      ? `Snapshot of this PC right now (JSON):\n${JSON.stringify(snapshot)}`
      : 'The user has NOT allowed sharing their mining stats, so you have no numbers from this PC. Answer generally and mention they can allow it in Settings > Privacy for advice about their own setup.';
    const m = await pickModel(key);
    const r = await call(`${API}/models/${m}:generateContent`, key, {
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [...turns, { role: 'user', parts: [{ text: `${context}\n\nQuestion: ${q}` }] }],
      tools: TOOLS,
      generationConfig: { temperature: 0.3, maxOutputTokens: 4096 },
    }, `Gemini (${m}): your question${snapshot ? ' plus your mining stats' : ''}`);
    count(r.usageMetadata?.totalTokenCount);
    const parts = r.candidates?.[0]?.content?.parts || [];
    const text = parts.filter(p => typeof p.text === 'string' && !p.thought).map(p => p.text).join('').trim();
    const proposals = parts.map(p => p.functionCall).filter(f => f?.name === 'propose_setting_change' && f.args)
      .map(f => ({ setting: String(f.args.setting), value: String(f.args.value ?? ''), reason: String(f.args.reason ?? '') }));
    if (!text && !proposals.length) throw new Error(r.candidates?.[0]?.finishReason === 'SAFETY' ? 'Gemini declined to answer that.' : 'Gemini sent an empty answer. Try asking again.');
    return { text, proposals, model: m };
  }

  return { ask, usage, model: () => model };
}

module.exports = { createAdvisor, normalize, PROPOSABLE, SYSTEM };
