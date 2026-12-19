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
- Whenever you suggest changing CPU threads, turning the CPU or GPU on or off, or skipping algorithms, you MUST call
  propose_setting_change in the same reply, so the user gets an Apply button. Never write "you can change it here" without
  that call. If they ask whether to try a different value, propose the value to try. Applying restarts mining with it.
- For anything you can't propose, say where it is in the app: CPU threads: Settings > Resource limits > CPU mining threads.
  Gemini key and the stats-sharing toggle: Settings. Huge pages, auto-switch tables, Start/Stop: Mining page.
  Totals and excluded algorithms: Profitability page.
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
  let models = null;

  // Google's free quota resets at midnight Pacific time, so "today" is the Pacific date.
  const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  function usage() {
    try { const u = JSON.parse(fs.readFileSync(usageFile, 'utf8')); if (u.date === today()) return { models: {}, ...u }; } catch { /* first use */ }
    return { date: today(), requests: 0, tokens: 0, models: {} };
  }
  function save(change) {
    const u = usage();
    change(u);
    fs.writeFileSync(usageFile, JSON.stringify(u));
  }
  const modelUse = (u, m) => (u.models[m] ??= { used: 0, limit: null });

  /** Google sends no quota headers; its 429 body names the exact daily limit for that model. Returns it, or null. */
  function dailyLimitFrom(err) {
    for (const d of err?.details || []) for (const v of d.violations || []) {
      if (/PerDay/i.test(v.quotaId || '') && Number(v.quotaValue) > 0) return Number(v.quotaValue);
    }
    return null;
  }

  async function send(url, key, body, purpose, timeoutMs) {
    return net.request(url, { purpose, accept: 'application/json', timeoutMs, method: body ? 'POST' : 'GET',
      headers: { 'x-goog-api-key': key, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  }
  async function refused(res) {
    const msg = (await res.json().catch(() => null))?.error?.message || '';
    return new Error(/api key/i.test(msg) ? 'Google rejected the Gemini API key. Check it in Settings.' : `Gemini refused the request: ${msg || res.status}`);
  }

  /**
   * Models to try, fastest first. Measured 2026-12-19: Flash-Lite answers in about 1 s; full Flash took 35-60 s
   * and the newest one was often "overloaded" (503). The next ones are used when one is busy or out of quota.
   */
  async function pickModels(key) {
    if (models) return models;
    const res = await send(`${API}/models?pageSize=200`, key, null, 'Gemini: which models your key can use', 20000);
    if ([400, 401, 403].includes(res.status)) throw await refused(res);
    const names = res.ok ? ((await res.json()).models || []).map(m => m.name.replace(/^models\//, '')) : [];
    const ver = n => Number(n.match(/gemini-(\d+(?:\.\d+)?)/)?.[1] ?? 0);
    const newest = re => names.filter(n => re.test(n)).sort((a, b) => ver(b) - ver(a));
    models = [...newest(/^gemini-\d+(\.\d+)?-flash-lite$/).slice(0, 2), 'gemini-flash-lite-latest', ...newest(/^gemini-\d+(\.\d+)?-flash$/).slice(0, 2)];
    models = [...new Set(models)];
    return models;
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
    const body = {
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [...turns, { role: 'user', parts: [{ text: `${context}\n\nQuestion: ${q}` }] }],
      tools: TOOLS,
      generationConfig: { temperature: 0.3, maxOutputTokens: 2048 },
    };
    let last = 'Gemini is busy right now. Try again in a minute.';
    for (const m of await pickModels(key)) {
      const u = usage();
      if (modelUse(u, m).limit != null && modelUse(u, m).used >= modelUse(u, m).limit) continue; // known to be out for today
      let res;
      try { res = await send(`${API}/models/${m}:generateContent`, key, body, `Gemini (${m}): your question${snapshot ? ' plus your mining stats' : ''}`, /lite/.test(m) ? 20000 : 45000); }
      catch { last = `${m} took too long to answer.`; continue; } // timeout or network: try the next model
      if (res.status === 429) {
        const limit = dailyLimitFrom((await res.json().catch(() => null))?.error);
        if (limit) save(x => { const mu = modelUse(x, m); mu.limit = limit; mu.used = Math.max(mu.used, limit); });
        last = limit ? `You've used all ${limit} of today's free questions for every available model. They reset at midnight Pacific time.` : 'Gemini\'s free per-minute limit was hit. Wait a minute and ask again.';
        continue;
      }
      if (res.status >= 500) { last = 'Gemini is overloaded right now (Google answered 503). Try again in a minute.'; continue; }
      if (!res.ok) throw await refused(res);
      const r = await res.json();
      model = m;
      save(x => { x.requests += 1; x.tokens += Number(r.usageMetadata?.totalTokenCount) || 0; modelUse(x, m).used += 1; });
      const parts = r.candidates?.[0]?.content?.parts || [];
      const text = parts.filter(p => typeof p.text === 'string' && !p.thought).map(p => p.text).join('').trim();
      const proposals = parts.map(p => p.functionCall).filter(f => f?.name === 'propose_setting_change' && f.args)
        .map(f => ({ setting: String(f.args.setting), value: String(f.args.value ?? ''), reason: String(f.args.reason ?? '') }));
      if (!text && !proposals.length) throw new Error(r.candidates?.[0]?.finishReason === 'SAFETY' ? 'Gemini declined to answer that.' : 'Gemini sent an empty answer. Try asking again.');
      return { text, proposals, model: m };
    }
    throw new Error(last);
  }

  /** For the status line: which model answers first, and its real daily limit once Google has told us. */
  function status() {
    const u = usage();
    const first = (models || []).find(m => !(modelUse(u, m).limit != null && modelUse(u, m).used >= modelUse(u, m).limit)) ?? model;
    const mu = first ? modelUse(u, first) : null;
    return { requests: u.requests, model: first, left: mu?.limit != null ? Math.max(0, mu.limit - mu.used) : null, limit: mu?.limit ?? null };
  }

  return { ask, usage, status, model: () => model };
}

module.exports = { createAdvisor, normalize, PROPOSABLE, SYSTEM };
