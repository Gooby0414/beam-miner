// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 BEAM
// UI logic. Runs sandboxed; talks to the main process only through window.beam (preload.js).
// All dynamic text goes through textContent, never innerHTML.
'use strict';

const $ = s => document.querySelector(s);
function el(tag, props = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else n.setAttribute(k, v);
  }
  for (const c of children) if (c != null) n.append(c);
  return n;
}
const GB = 1024 ** 3;
const fmtGB = b => `${(b / GB).toFixed(1)} GB`;
const fmt = (v, unit, d = 0) => (v == null ? '—' : `${v.toFixed(d)}${unit}`);

// ---------- Navigation ----------
const ICON = {
  dashboard: 'M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z',
  mining: 'M14 4l6 6-3 3-6-6zM11 7L3 15v6h6l8-8',
  profit: 'M3 20h18M6 16v-5M11 16V8M16 16v-3M21 4l-6 6-4-3-8 7',
  account: 'M2 5h12v9H2zM10 17h10v-9h-3M6 14v3M4 17h5',
  intel: 'M12 3a6 6 0 0 0-3 11v3h6v-3a6 6 0 0 0-3-11zM9 21h6',
  hardware: 'M5 5h14v14H5zM9 9h6v6H9zM9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3',
  wallets: 'M3 7h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H3zM3 7l12-4v4M16 13h2',
  analytics: 'M4 20V10M10 20V4M16 20v-8M22 20H2',
  transparency: 'M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6zM9 12l2 2 4-4',
  settings: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19 12l2-1-1-3-2 .5-1.5-1.5.5-2-3-1-1 2h-2L10 3 7 4l.5 2L6 7.5 4 7 3 10l2 1v2l-2 1 1 3 2-.5L7.5 18 7 20l3 1 1-2h2l1 2 3-1-.5-2 1.5-1.5 2 .5 1-3-2-1z',
};

const PLANNED = {
};

const NAV = [
  ['Overview', [['dashboard', 'Dashboard'], ['mining', 'Mining'], ['profit', 'Profitability'], ['intel', 'Intelligence'], ['account', 'Account']]],
  ['Machine', [['hardware', 'Hardware'], ['analytics', 'Analytics']]],
  ['Trust', [['transparency', 'Transparency'], ['settings', 'Settings']]],
];

function svgIcon(d) {
  const ns = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(ns, 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.7'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('stroke-linecap', 'round');
  const p = document.createElementNS(ns, 'path'); p.setAttribute('d', d); s.append(p);
  return s;
}

function buildNav() {
  const nav = $('#nav');
  for (const [group, items] of NAV) {
    nav.append(el('div', { class: 'nav-group', text: group }));
    for (const [id, label] of items) {
      nav.append(el('a', { class: 'nav-item', href: `#${id}`, 'data-page': id }, svgIcon(ICON[id]), el('span', { text: label }),
        PLANNED[id] ? el('span', { class: 'badge', text: `Phase ${PLANNED[id].phase}` }) : null));
    }
  }
}

let SIGNED_IN = null; // null until checked; false = only the sign-in page is reachable
function setSignedIn(on) {
  SIGNED_IN = on;
  document.body.classList.toggle('gated', !on);
  showPage();
}

function showPage() {
  const id = SIGNED_IN === false ? 'account' : location.hash.slice(1) || 'dashboard';
  document.querySelectorAll('.nav-item').forEach(a => a.classList.toggle('active', a.dataset.page === id));
  document.querySelectorAll('.page').forEach(p => { p.hidden = true; });
  const label = NAV.flatMap(g => g[1]).find(([k]) => k === id)?.[1] ?? 'Dashboard';
  $('#page-title').textContent = label;
  if (PLANNED[id]) {
    const p = PLANNED[id];
    const page = $('#page-planned');
    page.replaceChildren(el('div', { class: 'card planned-hero' },
      el('span', { class: 'tag plain', text: `Not built yet · Phase ${p.phase}` }),
      el('h2', { text: p.title }), el('p', { class: 'muted', text: p.intro }),
      el('ul', { class: 'planned-list' }, ...p.items.map(t => el('li', { text: t })))),
      el('p', { class: 'muted small', text: 'This page shows the plan only. Nothing here works yet, and the app does not pretend otherwise.' }));
    page.hidden = false;
  } else {
    ($(`#page-${id}`) ?? $('#page-dashboard')).hidden = false;
    if (id === 'transparency') renderNetwork();
    if (id === 'profit') { renderProfit(); refreshAccount().then(renderProfit); }
    if (id === 'intel') renderAiStatus();
    if (id === 'settings') { refreshKeyStatus(); window.beam.getConfig().then(c => { CONFIG = c; fillSettings(); }); } // another PC in the account may have changed them
    if (id === 'analytics') renderAnalytics();
    if (id === 'account') renderAccount();
  }
}

// ---------- Hardware ----------
let HW = null;

function kv(target, rows) {
  target.replaceChildren(...rows.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v ?? '—' })]));
}

function renderHardware(data) {
  HW = data;
  const { hw, capabilities, recommendations, recommendedLimits } = data;
  $('#hw-detected-at').textContent = `Detected ${new Date(hw.detectedAt).toLocaleString()} · read locally, nothing sent`;
  kv($('#hw-cpu'), [
    ['Model', hw.cpu.brand], ['Cores / threads', `${hw.cpu.cores} / ${hw.cpu.threads}`],
    ['Base clock', hw.cpu.baseGHz ? `${hw.cpu.baseGHz} GHz` : null],
    ['L3 cache', hw.cpu.cacheL3Bytes ? `${Math.round(hw.cpu.cacheL3Bytes / 1048576)} MB` : null],
    ['Hardware AES', hw.cpu.aes === true ? 'Yes' : hw.cpu.aes === false ? 'No' : 'Not reported by Windows'],
    ['Temperature sensor', hw.cpu.tempAvailable ? 'Available' : 'Not readable without a sensor driver'],
  ]);
  kv($('#hw-sys'), [
    ['Operating system', `${hw.os.distro} (${hw.os.release})`], ['Architecture', hw.os.arch],
    ['Installed RAM', fmtGB(hw.memory.total)], ['GPUs found', String(hw.gpus.length)],
    ['Recommended CPU threads', String(recommendedLimits.cpuThreads)],
  ]);

  const gpuBox = $('#hw-gpus');
  if (!hw.gpus.length) gpuBox.replaceChildren(el('p', { class: 'muted', text: 'No dedicated GPU found. CPU mining still works.' }));
  else gpuBox.replaceChildren(...hw.gpus.map(g => el('div', { class: 'gpu', id: `gpu-${g.index}` },
    el('div', { class: 'gpu-head' }, el('span', { text: g.name }), el('span', { class: 'tag plain', text: g.vendor.toUpperCase() })),
    el('dl', { class: 'kv' }, el('dt', { text: 'VRAM' }), el('dd', { text: g.vramMB ? `${(g.vramMB / 1024).toFixed(1)} GB` : 'Unknown' }),
      el('dt', { text: 'Driver' }), el('dd', { text: g.driver ?? '—' }),
      el('dt', { text: 'Live telemetry' }), el('dd', { text: g.telemetry })),
    g.telemetry === 'nvidia-smi' ? el('div', { class: 'meters' },
      ...[['util', 'Load'], ['temp', 'Temperature'], ['power', 'Power'], ['vram', 'VRAM used']].map(([k, l]) =>
        el('div', { class: 'meter' }, el('div', { class: 'label', text: l }), el('div', { class: 'num', 'data-m': k, text: '—' }),
          el('div', { class: 'bar' }, el('div', { class: 'fill', 'data-f': k }))))) : null)));

  const tbody = $('#hw-caps tbody');
  tbody.replaceChildren(...capabilities.map(c => el('tr', {},
    el('td', { text: c.name }), el('td', { text: c.coins.join(', ') }),
    el('td', {}, el('div', { text: c.device }), el('div', { class: 'sub', text: c.deviceName })),
    el('td', {}, el('span', { class: `tag ${c.status}`, text: c.status })),
    el('td', { class: 'muted', text: c.reasons.join(' ') }),
    el('td', { class: 'muted', text: c.engine }))));

  const recs = recommendations.map(t => el('li', { text: t }));
  $('#dash-recs').replaceChildren(...recs);
  $('#welcome-recs').replaceChildren(...recommendations.map(t => el('li', { text: t })));
  $('#threads-hint').textContent = `Recommended for this PC: ${recommendedLimits.cpuThreads}. Leave empty to use it.`;
  const g0 = hw.gpus.find(g => g.telemetry === 'nvidia-smi');
  $('#d-gpu-label').textContent = g0 ? g0.name.replace(/^NVIDIA\s+/i, '') : 'GPU';
}

// ---------- Live telemetry ----------
const HIST = 90;
const history = { cpu: [], mem: [], gpu: [] };
const push = (a, v) => { a.push(v); if (a.length > HIST) a.shift(); };

function spark(canvas, values, color) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.strokeStyle = 'rgba(199,205,214,.12)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, h - 0.5); ctx.lineTo(w, h - 0.5); ctx.stroke();
  const pts = values.map((v, i) => [w - (values.length - 1 - i) * (w / (HIST - 1)), h - 2 - (Math.min(100, v ?? 0) / 100) * (h - 4)]);
  if (pts.length < 2) return;
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, `${color}55`); grad.addColorStop(1, `${color}00`);
  ctx.beginPath(); ctx.moveTo(pts[0][0], h);
  pts.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.lineTo(pts.at(-1)[0], h); ctx.closePath(); ctx.fillStyle = grad; ctx.fill();
  ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.strokeStyle = color; ctx.lineWidth = 1.6; ctx.stroke();
}

function setMeter(card, key, text, pct) {
  const n = card.querySelector(`[data-m="${key}"]`); if (n) n.textContent = text;
  const f = card.querySelector(`[data-f="${key}"]`);
  if (f) { f.style.width = `${Math.max(0, Math.min(100, pct ?? 0))}%`; f.classList.toggle('hot', (pct ?? 0) > 85); }
}

async function tick() {
  let t;
  try { t = await window.beam.telemetry(); } catch { return; }
  const memPct = (t.memory.used / t.memory.total) * 100;
  push(history.cpu, t.cpu.loadPct); push(history.mem, memPct);
  $('#d-cpu').textContent = fmt(t.cpu.loadPct, '%');
  $('#d-cpu-sub').textContent = t.cpu.tempC != null ? `${t.cpu.tempC.toFixed(0)} °C` : 'Temperature not readable on this PC';
  $('#d-mem').textContent = fmt(memPct, '%');
  $('#d-mem-sub').textContent = `${fmtGB(t.memory.used)} used of ${fmtGB(t.memory.total)}`;

  const g = t.nvidia[0];
  if (g) {
    push(history.gpu, g.utilPct);
    $('#d-gpu').textContent = fmt(g.utilPct, '%');
    $('#d-gpu-sub').textContent = [fmt(g.tempC, ' °C'), fmt(g.powerW, ' W'), g.fanPct != null ? `fan ${g.fanPct}%` : null].filter(Boolean).join(' · ');
  } else {
    $('#d-gpu').textContent = '—';
    $('#d-gpu-sub').textContent = HW?.hw.gpus.length ? 'Live GPU data not available for this GPU yet' : 'No dedicated GPU';
  }
  for (const n of t.nvidia) {
    const card = document.getElementById(`gpu-${n.index}`);
    if (!card) continue;
    setMeter(card, 'util', fmt(n.utilPct, '%'), n.utilPct);
    setMeter(card, 'temp', fmt(n.tempC, ' °C'), n.tempC);
    setMeter(card, 'power', n.powerW != null ? `${n.powerW.toFixed(0)} / ${n.powerLimitW?.toFixed(0) ?? '?'} W` : '—', n.powerLimitW ? (n.powerW / n.powerLimitW) * 100 : 0);
    setMeter(card, 'vram', n.vramUsedMB != null ? `${(n.vramUsedMB / 1024).toFixed(1)} GB` : '—', n.vramTotalMB ? (n.vramUsedMB / n.vramTotalMB) * 100 : 0);
  }
  if (!$('#page-dashboard').hidden) {
    spark($('#spark-cpu'), history.cpu, '#d4af6a');
    spark($('#spark-mem'), history.mem, '#c7cdd6');
    spark($('#spark-gpu'), history.gpu, '#ecd8a8');
  }
  renderMining(await window.beam.minerStatus());
  renderUpdate(await window.beam.updateStatus());
  const log = await window.beam.networkLog();
  $('#net-count').textContent = log.length;
  $('#net-pill .dot').className = `dot ${log.some(r => r.action === 'blocked') ? 'dot-warn' : 'dot-ok'}`;
}

// ---------- Mining ----------
const fmtHr = h => (h == null ? '—' : h >= 1e6 ? `${(h / 1e6).toFixed(2)} MH/s` : h >= 1000 ? `${(h / 1000).toFixed(2)} kH/s` : `${h.toFixed(0)} H/s`);
const fmtDur = s => { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${h}h ${m}m` : `${m}m`; };
const ipcMsg = err => err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

async function renderEngine() {
  const e = await window.beam.engineStatus();
  kv($('#engine-kv'), [['Engine', `${e.name} ${e.version}`], ['License', e.license], ['Fee', e.fee],
    ['Status', { ready: 'Installed and verified', 'not-installed': 'Not installed', blocked: 'Blocked by antivirus', removed: 'Removed by antivirus', tampered: 'Changed since install' }[e.state] ?? e.state],
    ['Folder', e.dir]]);
  if (e.cuda) $('#engine-kv').append(el('dt', { text: 'GPU engine' }), el('dd', { text: `${e.cuda.name} ${e.cuda.version}: ${e.cuda.state === 'ready' ? 'installed and verified' : e.cuda.state}` }));
  if (e.srb) $('#engine-kv').append(el('dt', { text: 'GPU auto-switch engine' }), el('dd', { text: `${e.srb.name} ${e.srb.version} (closed source, ${e.srb.fee}): ${e.srb.state === 'ready' ? 'installed and verified' : e.srb.state}` }));
  $('#use-gpu-row').hidden = !e.cuda;
  const ready = e.state === 'ready' && (!e.cuda || e.cuda.state === 'ready');
  $('#engine-msg').textContent = e.message ?? e.cuda?.message ?? e.srb?.message ?? '';
  // SRBMiner is optional: without it the GPU still mines KawPow, so it never blocks Start.
  $('#engine-install').hidden = ready && (!e.srb || e.srb.state === 'ready');
  window.beam.hugePagesStatus().then(renderHugePages);
  $('#engine-allow').hidden = ![e.state, e.cuda?.state, e.srb?.state].some(x => ['blocked', 'removed'].includes(x));
  // Start fetches and verifies any missing engine itself, so it's never blocked on the Download button.
  $('#mine-start').disabled = false;
  if (!ready) $('#engine-msg').textContent ||= 'Start downloads and verifies the engines first (one time, about a minute).';
  return e;
}

function renderLog(pre, lines) {
  const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 8;
  pre.textContent = lines.length ? lines.join('\n') : 'Nothing yet.';
  if (atBottom) pre.scrollTop = pre.scrollHeight;
}

function renderPlan(plans = {}) {
  $('#gpu-plan').hidden = !plans.cpu && !plans.gpu;
  for (const d of ['cpu', 'gpu']) {
    const plan = plans[d];
    $(`#plan-${d}`).hidden = !plan;
    if (!plan) continue;
    $(`#${d}-plan-why`).textContent = plan.why;
    $(`#${d}-plan-table`).replaceChildren(...plan.ranking.map(r => el('tr', {}, ...[
      el('td', { text: r.algo + (r.algo === plan.algo ? ' (mining)' : '') }),
      el('td', { text: fmtHr(r.hashrate) }),
      el('td', { text: `${(r.btcPerDay * 1e8).toFixed(0)} sats/day` }),
      el('td', { text: r.usable ? r.engine : 'skipped: too few miners to trust' }),
    ])));
  }
}

let LAST_PLANS = {}, LAST_EARN = null;
function renderMining({ cpu, gpu, plans }) {
  renderPlan(plans);
  LAST_PLANS = plans || {};
  if (!$('#page-profit').hidden) renderProfit();
  const on = cpu.running || gpu.running;
  const parts = [cpu, gpu].filter(m => m.running).map(m => fmtHr(m.stats?.hashrate?.[0]));
  $('#mining-pill-text').textContent = on ? `Mining · ${parts.join(' + ')}` : 'Not mining';
  $('#mining-pill .dot').className = `dot ${on ? 'dot-ok' : 'dot-idle'}`;
  $('#d-mining').textContent = on ? 'Mining' : 'Idle';
  $('#d-mining').className = `value ${on ? 'ok-v' : 'muted-v'}`;
  $('#d-mining-sub').textContent = on ? [cpu.running && 'CPU', gpu.running && 'GPU'].filter(Boolean).join(' + ') : 'Start from the Mining page';
  const paused = [cpu, gpu].find(m => m.running && m.paused);
  const pauseText = paused?.paused === 'battery' ? 'Paused: on battery power. Plug in, or turn on "Keep mining on battery" in Settings.' : paused ? 'Paused by the miner.' : '';
  $('#d-hash').textContent = on ? parts.join(' + ') : '—';
  // This PC's pay rate right now: the auto-switch's measured speed x zpool's 24 h payouts, after fees.
  const est = ['cpu', 'gpu'].filter(d => ({ cpu, gpu })[d].running && LAST_PLANS[d])
    .reduce((t, d) => t + (LAST_PLANS[d].ranking.find(x => x.algo === LAST_PLANS[d].algo)?.btcPerDay ?? 0), 0);
  $('#d-est').textContent = on && est ? `${Math.round(est * 1e8)} sats/day` : '—';
  $('#d-est').className = `value ${on && est ? '' : 'muted-v'}`;
  $('#d-est-sub').textContent = !on ? 'Not mining' : est ? `${LAST_EARN?.usd ? `≈ $${(est * LAST_EARN.usd).toFixed(2)}/day · ` : ''}estimate, not money earned` : 'Measuring this PC first…';
  $('#d-hash-sub').textContent = pauseText || (on ? `${(cpu.stats?.sharesGood ?? 0) + (gpu.stats?.sharesGood ?? 0)} accepted shares` : 'No engine running');
  if ($('#page-mining').hidden) return;
  $('#mine-start').hidden = on;
  $('#mine-stop').hidden = !on;
  const err = [cpu.error && `CPU: ${cpu.error}`, gpu.error && `GPU: ${gpu.error}`].filter(Boolean).join(' · ');
  if (err || pauseText) $('#mine-msg').textContent = [pauseText, err].filter(Boolean).join(' · ');
  for (const [k, m, extra] of [['cpu', cpu, m => `${m.pool?.algorithm ?? ''} · ${m.threads} threads`], ['gpu', gpu, m => `${m.pool?.algorithm ?? ''} · NVIDIA`]]) {
    const s = m.stats;
    $(`#m-${k}`).textContent = m.running ? fmtHr(s?.hashrate?.[0]) : '—';
    $(`#m-${k}-sub`).textContent = m.running ? `60 s avg ${fmtHr(s?.hashrate?.[1])} · ${extra(m)}${s ? ` · ${fmtDur(s.uptime)}` : ''}` : 'Off';
    renderLog($(`#m-log-${k}`), m.log);
  }
  const good = (cpu.stats?.sharesGood ?? 0) + (gpu.stats?.sharesGood ?? 0);
  const total = (cpu.stats?.sharesTotal ?? 0) + (gpu.stats?.sharesTotal ?? 0);
  $('#m-shares').textContent = on ? `${good}` : '—';
  $('#m-shares-sub').textContent = on ? `${total - good} rejected` : '';
  const pool = cpu.pool ?? gpu.pool;
  $('#m-pool').textContent = on && pool ? `${pool.name} → ${pool.coin}` : '—';
  $('#m-pool-sub').textContent = on && pool ? pool.fee : '';
  $('#m-payout').textContent = on && pool ? `${pool.name}: ${pool.payout} Check your balance at ${pool.dashboard}` : '';
}

const coinAmt = (v, coin) => v == null ? '—' : `${Number(v).toFixed(8).replace(/0+$/, '').replace(/\.$/, '') || '0'} ${coin}`;
const usdAmt = (v, usd) => usd && v != null ? `≈ $${(v * usd).toFixed(2)}` : '';
function renderHugePages(h) {
  $('#hp-row').hidden = h === 'unsupported'; // macOS: no large pages for apps
  if (h === 'unsupported') return;
  $('#hp-enable').hidden = h !== 'missing';
  const [head, body] = {
    active: ['Huge pages: on ✓', 'RandomX runs about 50% faster now. The auto-switch re-measures it and switches if it beats the current pick.'],
    signout: ['Huge pages: allowed, one step left.', 'Sign out of Windows and back in (or restart the PC). They switch on after that.'],
    missing: ['Huge pages: off.', 'They make RandomX CPU mining about 50% faster. Windows needs to allow it once: approve the admin prompt, then sign out of Windows and back in.'],
  }[h] || ['', ''];
  $('#hp-text').replaceChildren(el('strong', { text: head }), ' ', el('span', { class: 'muted', text: body }));
}
function renderEarnings(e) {
  if (!e) return;
  LAST_EARN = e;
  const c = e.coin;
  $('#d-conf').textContent = coinAmt(e.lifetime, c); $('#d-conf').className = 'value';
  $('#d-conf-sub').textContent = `${e.usd ? `${usdAmt(e.lifetime, e.usd)} · ` : ''}confirmed by the pools${e.unconfirmed ? `, + ${coinAmt(e.unconfirmed, c)} on the way` : ''}`;
  $('#earn-life').textContent = coinAmt(e.lifetime, c); $('#earn-life-usd').textContent = usdAmt(e.lifetime, e.usd) + (e.unconfirmed ? ` · + ${coinAmt(e.unconfirmed, c)} being confirmed` : '');
  $('#earn-pending').textContent = coinAmt(e.pending, c); $('#earn-pending-usd').textContent = usdAmt(e.pending, e.usd);
  $('#earn-paid').textContent = coinAmt(e.paid, c); $('#earn-paid-usd').textContent = usdAmt(e.paid, e.usd);
  const next = e.sources.filter(s => s.threshold).sort((a, b) => (b.pending / b.threshold) - (a.pending / a.threshold))[0];
  $('#earn-next').textContent = next ? `${Math.min(100, (100 * next.pending / next.threshold)).toFixed(1)}%` : '—';
  $('#earn-next-sub').textContent = next ? `${next.name} pays at ${next.threshold} ${c}` : '';
  $('#earn-detail').textContent = e.sources.map(s => `${s.name}: ${coinAmt(s.pending, c)} waiting${s.unconfirmed ? ` (${coinAmt(s.unconfirmed, c)} of it not yet exchanged to BTC, an estimate that can shift)` : ''}, ${coinAmt(s.paid, c)} paid${s.error ? ` (last check failed: ${s.error})` : ''}`).join(' · ')
    + ` · Updated ${new Date(e.updated).toLocaleTimeString()}. Held by the pools under your address, so updates and a future BEAM account can't lose it.`;
}
async function refreshEarnings() {
  try { renderEarnings(await window.beam.refreshEarnings()); }
  catch (err) { $('#earn-detail').textContent = ipcMsg(err); if (!LAST_EARN) $('#d-conf-sub').textContent = 'Start mining once to see it'; }
}

// ---------- Profitability ----------
// ---------- Account (multi-PC) ----------
let LAST_ACCOUNT = null;
const ago = t => { if (!t) return '—'; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };

/** Devices on the user's other PCs: home-network PCs first (their own numbers), then PCs only the pools report. */
function otherPcDevices() {
  const a = LAST_ACCOUNT;
  if (!a?.joined) return [];
  const out = [], workers = new Set([a.me.worker.toLowerCase()]);
  for (const p of a.peers) {
    if (p.record?.worker) workers.add(p.record.worker.toLowerCase());
    if (!p.online) continue;
    for (const d of ['cpu', 'gpu']) { const n = p.record?.now?.[d]; if (n) out.push({ pc: p.name, device: d, algo: n.algo, hs: n.hs, sats: n.sats, via: 'home' }); }
  }
  for (const w of a.pool?.workers ?? []) if (!workers.has(w.worker.toLowerCase())) out.push({ pc: w.worker, device: w.device, algo: w.algo, hs: w.hs, sats: w.sats, via: 'pool' });
  return out;
}

async function refreshAccount() {
  try { LAST_ACCOUNT = await window.beam.accountStatus(); } catch { /* keep the last one */ }
  return LAST_ACCOUNT;
}

async function renderAccount() {
  const a = await refreshAccount();
  if (a.joined !== SIGNED_IN) { setSignedIn(a.joined); return; }
  $('#acct-out').hidden = a.joined; $('#acct-in').hidden = !a.joined;
  if (!a.joined) { if (a.address && !$('#acct-form').address.value) $('#acct-form').address.value = a.address; return; }
  $('#acct-who').textContent = `Signed in as ${a.address.slice(0, 8)}…${a.address.slice(-6)}. This PC is "${a.me.name}", mining as worker "${a.me.worker}" (change the name in Settings).`;
  const warn = [];
  if (a.needsRejoin) warn.push('Security upgrade: to link your PCs, sign out and sign in again with a 14+ character password. Mining on this PC is not affected.');
  const names = [a.me.worker, ...a.peers.map(p => p.record?.worker).filter(Boolean)].map(w => w.toLowerCase());
  if (new Set(names).size < names.length) warn.push('Two of your PCs use the same worker name, so the pools count them as one. Give each PC its own name in Settings.');
  $('#acct-lan').checked = a.lan;
  if (a.lan && !a.listening && !a.needsRejoin) warn.push('This PC is not listening for your other PCs yet. If Windows asked about network access, allow BEAM Miner on private networks.');
  $('#acct-warn').hidden = !warn.length; $('#acct-warn').textContent = warn.join(' ');
  const dev = n => (n ? `${n.algo ?? '—'} · ${fmtHr(n.hs)}` : 'off');
  const pays = (...ns) => { const v = ns.reduce((t, n) => t + (n?.sats ?? 0), 0); return v ? `${Math.round(v)} sats/day` : '—'; };
  const rows = [el('tr', {}, el('td', {}, el('span', { class: 'dot on' }), a.me.name, ' ', el('span', { class: 'pc-badge', text: 'this PC' })), el('td', { text: '—' }),
    el('td', { text: dev(a.me.now.cpu) }), el('td', { text: dev(a.me.now.gpu) }), el('td', { text: pays(a.me.now.cpu, a.me.now.gpu) }), el('td', { text: 'now' }), el('td'))];
  const known = new Set(names);
  for (const p of a.peers) {
    const n = p.online ? p.record?.now : null;
    const rm = el('button', { class: 'btn', text: 'Remove' });
    rm.addEventListener('click', async () => { if (confirm(`Remove "${p.name}" from your account on this PC? Its synced history is deleted here. It can be let back in under Removed PCs.\n\nRemoving only hides it on this PC. If it was lost, stolen or hacked, it still knows your account password and can come back as a new PC: sign in again with a NEW password on every PC you keep, then enter your Gemini key again and check the temperature limits and skipped algorithms, because it could have changed those.`)) { await window.beam.accountBlock(p.id); renderAccount(); } });
    rows.push(el('tr', {}, el('td', {}, el('span', { class: `dot${p.online ? ' on' : ''}` }), p.name), el('td', { text: 'Home network (encrypted)' }),
      el('td', { text: n ? dev(n.cpu) : 'offline' }), el('td', { text: n ? dev(n.gpu) : 'offline' }), el('td', { text: n ? pays(n.cpu, n.gpu) : '—' }),
      el('td', { text: p.online ? 'now' : ago(p.seen) }), el('td', {}, rm)));
  }
  const poolOnly = Object.create(null); // pool worker names are untrusted: no prototype keys
  for (const w of a.pool?.workers ?? []) if (!known.has(w.worker.toLowerCase())) (poolOnly[w.worker] ??= {})[w.device] = w;
  for (const [w, d] of Object.entries(poolOnly)) {
    rows.push(el('tr', {}, el('td', {}, el('span', { class: 'dot on' }), w), el('td', { text: 'Pool report only' }),
      el('td', { text: d.cpu ? `${d.cpu.algo} · ${fmtHr(d.cpu.hs)}` : '—' }), el('td', { text: d.gpu ? `${d.gpu.algo} · ${fmtHr(d.gpu.hs)}` : '—' }),
      el('td', { text: pays(d.cpu, d.gpu) }), el('td', { text: ago(a.pool.at) }), el('td')));
  }
  $('#acct-pcs').replaceChildren(...rows);
  $('#acct-alone').hidden = !a.lan || a.peers.length > 0;
  $('#acct-pool-note').hidden = !Object.keys(poolOnly).length && !a.pool?.errors?.length;
  $('#acct-pool-note').textContent = `"Pool report only" means the pools see that worker mining to your address but it isn't on this PC's network (or isn't signed in), so there are no temperatures or history for it. Pool speeds are estimates from shares and jump around.${a.pool?.errors?.length ? ` Couldn't reach: ${a.pool.errors.join('; ')}.` : ''}`;
  $('#acct-blocked-card').hidden = !a.blocked.length;
  $('#acct-blocked').replaceChildren(...a.blocked.map(id => { const b = el('button', { class: 'btn', text: 'Let back in' }); b.addEventListener('click', async () => { await window.beam.accountUnblock(id); renderAccount(); }); return el('li', {}, `${id.slice(0, 8)}… `, b); }));
}

function wireAccount() {
  $('#acct-form').addEventListener('submit', async ev => {
    ev.preventDefault();
    const f = ev.target;
    if (f.password.value !== f.confirm.value) { $('#acct-msg').textContent = "The passwords don't match."; return; }
    $('#acct-msg').textContent = 'Signing in…';
    try {
      await window.beam.accountJoin(f.address.value.trim(), f.password.value);
      f.password.value = f.confirm.value = ''; $('#acct-msg').textContent = '';
      CONFIG = await window.beam.getConfig(); fillSettings(); renderDevice();
      $('#mine-form').address.value = CONFIG.mining.address ?? ''; refreshEarnings();
      location.hash = '#dashboard'; setSignedIn(true);
    }
    catch (err) { $('#acct-msg').textContent = ipcMsg(err); }
  });
  $('#acct-lan').addEventListener('change', async ev => { await window.beam.accountLan(ev.target.checked); renderAccount(); });
  $('#acct-leave').addEventListener('click', async () => {
    if (!confirm('Sign out on this PC? Mining stops until you sign in again. The Gemini API key and your other PCs\' history are removed from this PC. Your earnings at the pools and this PC\'s own history are kept.')) return;
    await window.beam.accountLeave(); setSignedIn(false);
  });
  setInterval(async () => {
    if (!$('#page-account').hidden) renderAccount();
    else if (!$('#page-profit').hidden) { await refreshAccount(); renderProfit(); }
  }, 60 * 1000);
  refreshAccount();
}

// ---------- Analytics ----------
// Colors validated for colorblind separation and contrast on the panel (dataviz validator, dark surface #0d0d13).
const AN_COLOR = { cpu: '#d28e05', gpu: '#338ced', total: '#c7cdd6' };
let AN_HOURS = 24;
const fmtSats = v => (v == null ? '—' : `${Math.round(v).toLocaleString()} sats`);
const fmtWhen = (t, hours) => new Date(t).toLocaleString([], hours > 24 ? { month: 'short', day: 'numeric', hour: 'numeric' } : { hour: 'numeric', minute: '2-digit' });

/** Average samples into about 240 buckets; an empty bucket stays null so the line shows a gap. */
function bucketize(samples, from, to, pick) {
  const n = 240, size = (to - from) / n, sums = new Array(n).fill(0), counts = new Array(n).fill(0), extra = new Array(n).fill(null);
  for (const s of samples) {
    const v = pick(s);
    if (v == null || !Number.isFinite(v.y ?? v)) continue;
    const i = Math.min(n - 1, Math.floor((s.t - from) / size));
    if (i < 0) continue;
    sums[i] += v.y ?? v; counts[i]++; extra[i] = v.note ?? extra[i];
  }
  return sums.map((sum, i) => ({ t: from + (i + 0.5) * size, y: counts[i] ? sum / counts[i] : null, note: extra[i] }));
}

/** Single-axis line chart with a hover crosshair. series: [{ name, color, points: [{t, y, note}] }]. */
function lineChart(host, { series, from, to, fmt, hours, zero = true }) {
  host.replaceChildren();
  if (series.length > 1) series = series.filter(s => s.points.some(p => p.y != null)); // a PC with nothing to show isn't a line
  if (!series.length) series = [{ name: '', color: AN_COLOR.total, points: [] }];
  const all = series.flatMap(s => s.points.map(p => p.y)).filter(v => v != null);
  if (!all.length) { host.append(el('div', { class: 'an-none', text: 'Nothing recorded in this range yet.' })); return; }
  const W = Math.max(320, host.clientWidth || 720), H = host.clientHeight || 180, L = 64, T = 10, B = 22;
  // Name lines at their right end only when there are two and the ends sit apart; otherwise the legend names them.
  const ends = series.map(s => [...s.points].reverse().find(p => p.y != null));
  let R = 12;
  let lo = zero ? 0 : Math.min(...all), hi = Math.max(...all);
  if (hi === lo) { hi = hi ? hi * 1.2 : 1; lo = zero ? 0 : lo * 0.8; }
  // Round axis steps (1, 2, 2.5, 5 x 10^n) so the labels read 0 / 200 / 400 / 600, not 198 / 396 / 594.
  const raw = (hi - lo) / 3, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(k => k * mag).find(k => k >= raw);
  lo = Math.floor(lo / step) * step; hi = lo + step * Math.ceil((hi - lo) / step - 1e-9); if (hi - lo < step * 3) hi = lo + step * 3;
  const yOf = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const endLabels = series.length === 2 && ends.every(Boolean) && Math.abs(yOf(ends[0].y) - yOf(ends[1].y)) >= 14 && series.every(s => s.name.length <= 6);
  if (endLabels) R = 44;
  const x = t => L + (t - from) / (to - from) * (W - L - R), y = yOf;
  const ns = 'http://www.w3.org/2000/svg', mk = (tag, a) => { const e = document.createElementNS(ns, tag); for (const k in a) e.setAttribute(k, a[k]); return e; };
  const svg = mk('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': series.map(s => s.name).join(' and ') + ' over time' });
  for (let k = 0; k <= Math.min(10, Math.round((hi - lo) / step)); k++) {
    const v = lo + k * step, yy = y(v);
    svg.append(mk('line', { class: 'grid-l', x1: L, x2: W - R, y1: yy, y2: yy }));
    const lab = mk('text', { class: 'ax', x: L - 8, y: yy + 4, 'text-anchor': 'end' }); lab.textContent = fmt(v, true); svg.append(lab);
  }
  const nt = W < 560 ? 2 : 3;
  for (let i = 0; i <= nt; i++) {
    const t = from + (to - from) * i / nt, lab = mk('text', { class: 'ax', x: x(t), y: H - 4, 'text-anchor': i === 0 ? 'start' : i === nt ? 'end' : 'middle' });
    lab.textContent = fmtWhen(t, hours); svg.append(lab);
  }
  for (const s of series) {
    let d = '', pen = false;
    for (const p of s.points) { if (p.y == null) { pen = false; continue; } d += `${pen ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.y).toFixed(1)}`; pen = true; }
    svg.append(mk('path', { d, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    const last = ends[series.indexOf(s)];
    if (endLabels && last) { const lab = mk('text', { class: 'lab', x: x(last.t) + 6, y: y(last.y) + 4 }); lab.textContent = s.name; svg.append(lab); }
  }
  const xh = mk('line', { class: 'xh', y1: T, y2: H - B, visibility: 'hidden' }); svg.append(xh);
  const dots = series.map(s => { const c = mk('circle', { r: 4, fill: s.color, stroke: '#0d0d13', 'stroke-width': 2, visibility: 'hidden' }); svg.append(c); return c; });
  const tip = el('div', { class: 'an-tip', hidden: true });
  const hit = mk('rect', { x: L, y: 0, width: W - L - R, height: H, fill: 'transparent' }); svg.append(hit);
  hit.addEventListener('mousemove', ev => {
    const box = svg.getBoundingClientRect(), px = (ev.clientX - box.left) * W / box.width;
    const i = Math.max(0, Math.min(series[0].points.length - 1, Math.round((px - L) / (W - L - R) * series[0].points.length - 0.5)));
    const t = series[0].points[i].t;
    xh.setAttribute('x1', x(t)); xh.setAttribute('x2', x(t)); xh.setAttribute('visibility', 'visible');
    const rows = [el('div', { class: 'muted', text: fmtWhen(t, Math.min(hours, 24)) })];
    series.forEach((s, k) => {
      const p = s.points[i];
      dots[k].setAttribute('visibility', p.y == null ? 'hidden' : 'visible');
      if (p.y != null) { dots[k].setAttribute('cx', x(t)); dots[k].setAttribute('cy', y(p.y)); }
      rows.push(el('div', {}, swatch(s.color), `${s.name}: `, el('b', { text: p.y == null ? 'not mining' : fmt(p.y) }), p.note ? ` · ${p.note}` : ''));
    });
    tip.replaceChildren(...rows); tip.hidden = false;
    const left = (x(t) / W) * box.width;
    tip.style.left = `${left > box.width * 0.6 ? left - tip.offsetWidth - 12 : left + 12}px`; tip.style.top = '6px';
  });
  hit.addEventListener('mouseleave', () => { tip.hidden = true; xh.setAttribute('visibility', 'hidden'); dots.forEach(d => d.setAttribute('visibility', 'hidden')); });
  host.append(svg, tip);
}

/** Color chip set through element.style: the page's security policy blocks inline style attributes. */
function swatch(color) { const sw = el('span', { class: 'sw' }); sw.style.background = color; return sw; }
function legend(host, series) {
  host.parentElement.querySelector('.an-legend')?.remove();
  series = series.filter(s => s.points.some(p => p.y != null));
  if (series.length < 2) return;
  host.after(el('div', { class: 'an-legend' }, ...series.map(s => el('span', {}, swatch(s.color), s.name))));
}

// One color per PC in "All PCs" view, in a fixed order (validated dark-surface categorical slots), never cycled.
const PC_COLORS = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];

/** This PC, your home-network PCs (their own history) and PCs only the pools report (recorded by this PC). */
function analyticsPcs(data) {
  const pcs = [{ key: 'me', name: `${data.me.name} (this PC)`, samples: data.samples }];
  const synced = new Set([data.me.worker.toLowerCase()]);
  // Other PCs pick their own names: they can't borrow this PC's "(this PC)" label.
  const theirs = n => String(n).replace(/(\s*\((this pc|pool report)\))+\s*$/i, '') || 'Unnamed PC';
  for (const p of data.peers) { pcs.push({ key: p.id, name: theirs(p.name), samples: p.samples }); if (p.worker) synced.add(p.worker.toLowerCase()); }
  const pool = Object.create(null);
  for (const s of data.samples) for (const w of s.pool ?? []) {
    if (synced.has(w.worker.toLowerCase())) continue;
    const pc = pool[w.worker] ??= { key: `pool:${w.worker}`, name: `${w.worker} (pool report)`, byT: new Map() };
    const row = pc.byT.get(s.t) ?? { t: s.t };
    row[w.device] = { algo: w.algo, hs: w.hs, sats: w.sats };
    pc.byT.set(s.t, row);
  }
  for (const pc of Object.values(pool)) pcs.push({ key: pc.key, name: pc.name, samples: [...pc.byT.values()] });
  return pcs.slice(0, PC_COLORS.length).map((p, i) => ({ ...p, color: PC_COLORS[i] }));
}

async function renderAnalytics() {
  const data = await window.beam.history(AN_HOURS);
  const { now, from, everyMin } = data;
  const hours = AN_HOURS, to = now;
  const pcs = analyticsPcs(data);
  const multi = pcs.length > 1;
  const pick = $('#an-pc');
  const want = pick.value || 'all';
  $('.an-pc').hidden = !multi;
  pick.replaceChildren(el('option', { value: 'all', text: 'All PCs' }), ...pcs.map(p => el('option', { value: p.key, text: p.name })));
  pick.value = multi && [...pick.options].some(o => o.value === want) ? want : multi ? 'all' : 'me';
  const all = multi && pick.value === 'all';
  const shown = all ? pcs : [pcs.find(p => p.key === pick.value) ?? pcs[0]];
  const step = everyMin / 1440; // one sample's share of a day
  const rate = s => (s.cpu?.sats ?? 0) + (s.gpu?.sats ?? 0);

  $('#an-empty').hidden = shown.some(p => p.samples.length);
  const mined = shown.flatMap(p => p.samples.filter(s => s.cpu || s.gpu));
  const upH = mined.length * everyMin / 60;
  $('#an-up').textContent = `${upH >= 10 ? Math.round(upH) : upH.toFixed(1)} h`;
  $('#an-up-sub').textContent = all ? `added up across ${pcs.length} PCs` : `${Math.round(100 * upH / hours)}% of the last ${hours >= 48 ? `${hours / 24} days` : `${hours} hours`}`;
  const est = mined.reduce((t, s) => t + rate(s) * step, 0);
  $('#an-est').textContent = mined.length ? fmtSats(est) : '—';
  const usd = LAST_EARN?.usd;
  $('#an-est-sub').textContent = mined.length && usd ? `≈ $${(est / 1e8 * usd).toFixed(2)} from the pay rate` : 'from the pay rate';
  // Confirmed earnings belong to the address, so they're the same for every PC: always read from this PC's record.
  const lives = data.samples.filter(s => s.life != null);
  const conf = lives.length > 1 ? lives.at(-1).life - lives[0].life : null;
  $('#an-conf').textContent = conf == null ? '—' : fmtSats(conf);
  $('#an-conf-sub').textContent = conf == null ? 'needs two earnings checks in this range' : multi ? 'all PCs together (the pools pay the address)' : 'confirmed lags the estimate by a few hours';
  const payBuckets = shown.map(p => bucketize(p.samples, from, to, s => (s.cpu || s.gpu ? rate(s) : null)));
  const totals = payBuckets[0].map((_, i) => payBuckets.reduce((t, b) => t + (b[i].y ?? 0), 0)).filter(v => v > 0);
  $('#an-rate').textContent = totals.length ? Math.round(totals.reduce((a, b) => a + b, 0) / totals.length).toLocaleString() : '—';

  const satsFmt = (v, axis) => (axis ? Math.round(v).toLocaleString() : `${Math.round(v).toLocaleString()} sats/day`);
  const paySeries = all
    ? pcs.map((p, i) => ({ name: p.name, color: p.color, points: payBuckets[i] }))
    : ['cpu', 'gpu'].map(d => ({ name: d.toUpperCase(), color: AN_COLOR[d], points: bucketize(shown[0].samples, from, to, s => s[d]?.sats != null ? { y: s[d].sats, note: s[d].algo } : null) }));
  $('#an-pay-note').textContent = all ? 'What each PC was earning (CPU + GPU), in sats/day after fees.' : 'What each device was earning, in sats/day after fees, at the speed it actually reached.';
  lineChart($('#an-pay'), { series: paySeries, from, to, fmt: satsFmt, hours });
  legend($('#an-pay'), paySeries);
  lineChart($('#an-life'), { series: [{ name: 'Confirmed', color: AN_COLOR.total, points: bucketize(data.samples, from, to, s => s.life) }],
    from, to, fmt: (v, axis) => (axis ? Math.round(v).toLocaleString() : fmtSats(v)), hours, zero: false });

  // Speed as % of that algorithm's usual (median) speed on that PC: algorithms differ by up to 1000x in H/s.
  const median = a => { const b = [...a].sort((x, y) => x - y); return b[Math.floor(b.length / 2)]; };
  for (const d of ['cpu', 'gpu']) {
    const series = shown.map(p => {
      const byAlgo = Object.create(null);
      for (const s of p.samples) if (s[d]?.hs) (byAlgo[s[d].algo] ??= []).push(s[d].hs);
      const usual = Object.fromEntries(Object.entries(byAlgo).map(([a, v]) => [a, median(v)]));
      return { name: all ? p.name : d.toUpperCase(), color: all ? p.color : AN_COLOR[d],
        points: bucketize(p.samples, from, to, s => s[d]?.hs ? { y: Math.min(1000, 100 * s[d].hs / usual[s[d].algo]), note: `${fmtHr(s[d].hs)} on ${s[d].algo}` } : null) };
    });
    lineChart($(`#an-${d}`), { series, from, to, fmt: v => `${Math.round(v)}%`, hours });
    legend($(`#an-${d}`), all ? series : []);
  }
  const temps = shown.filter(p => p.samples.some(s => s.gpu?.tempC != null)).map(p => ({ name: all ? p.name : 'GPU', color: all ? p.color : AN_COLOR.gpu,
    points: bucketize(p.samples, from, to, s => s.gpu?.tempC != null ? { y: s.gpu.tempC, note: s.gpu.w != null ? `${s.gpu.w} W` : null } : null) }));
  lineChart($('#an-temp'), { series: temps.length ? temps : [{ name: 'GPU', color: AN_COLOR.gpu, points: [] }], from, to, fmt: v => `${Math.round(v)} °C`, hours, zero: false });
  legend($('#an-temp'), all ? temps : []);

  const groups = Object.create(null);
  for (const p of shown) for (const s of p.samples) for (const d of ['cpu', 'gpu']) {
    if (!s[d]) continue;
    const g = groups[`${p.key}|${d}|${s[d].algo}`] ??= { pc: p.name, d, algo: s[d].algo ?? 'unknown', n: 0, hs: [], sats: [] };
    g.n++; if (s[d].hs) g.hs.push(s[d].hs); if (s[d].sats != null) g.sats.push(s[d].sats);
  }
  const avg = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const rows = Object.values(groups).sort((a, b) => a.pc.localeCompare(b.pc) || a.d.localeCompare(b.d) || b.n - a.n);
  if (rows.length > 100) rows.splice(0, rows.length, ...rows.sort((a, b) => b.n - a.n).slice(0, 100)); // a PC sending made-up names can't fill the page
  $('#an-algos').replaceChildren(...(rows.length ? rows.map(g => el('tr', {},
    el('td', { text: all ? `${g.pc} · ${g.d.toUpperCase()}` : g.d.toUpperCase() }), el('td', { text: g.algo }), el('td', { text: fmtDur(g.n * everyMin * 60) }),
    el('td', { text: fmtHr(avg(g.hs)) }), el('td', { text: avg(g.sats) == null ? '—' : `${Math.round(avg(g.sats)).toLocaleString()} sats/day` })))
    : [el('tr', {}, el('td', { colspan: 5, class: 'muted', text: 'Nothing mined in this range yet.' }))]));
}

function wireAnalytics() {
  document.querySelectorAll('.an-r').forEach(b => b.addEventListener('click', () => {
    AN_HOURS = Number(b.dataset.h);
    document.querySelectorAll('.an-r').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    renderAnalytics();
  }));
  $('#an-pc').addEventListener('change', renderAnalytics);
  setInterval(() => { if (!$('#page-analytics').hidden) renderAnalytics(); }, 5 * 60 * 1000);
  window.addEventListener('resize', () => { if (!$('#page-analytics').hidden) renderAnalytics(); });
}

function renderProfit() {
  const usd = LAST_EARN?.usd;
  const rows = ['cpu', 'gpu'].map(d => [d, LAST_PLANS[d]]).filter(([, p]) => p);
  const others = otherPcDevices();
  const multi = others.length > 0;
  let total = 0;
  const line = (who, algo, hs, sats) => el('tr', {}, ...[el('td', { text: who }), el('td', { text: algo ?? '—' }),
    el('td', { text: hs ? fmtHr(hs) : '—' }), el('td', { text: sats == null ? '—' : `${Math.round(sats)} sats/day` }),
    el('td', { text: usd && sats != null ? `$${(sats / 1e8 * usd).toFixed(2)}/day` : '—' })]);
  $('#profit-table').replaceChildren(...rows.map(([d, p]) => {
    const r = p.ranking.find(x => x.algo === p.algo);
    const btc = r?.btcPerDay ?? 0; total += btc;
    return line(multi ? `This PC · ${d.toUpperCase()}` : d.toUpperCase(), p.algo + (p.calibrating ? ' (measuring)' : ''), r?.hashrate, btc * 1e8);
  }), ...others.map(o => { total += (o.sats ?? 0) / 1e8; return line(`${o.pc} · ${o.device.toUpperCase()}`, o.algo, o.hs, o.sats); }));
  $('#profit-empty').hidden = rows.length + others.length > 0;
  $('#profit-totals').hidden = !rows.length && !others.length;
  $('#pt-day-label').textContent = multi ? `Total per day, ${new Set(['me', ...others.map(o => o.pc)]).size} PCs` : 'Total per day';
  $('#pt-day').textContent = `${(total * 1e8).toFixed(0)} sats`;
  $('#pt-day-sub').textContent = usd ? `≈ $${(total * usd).toFixed(2)} per day` : 'per day';
  $('#pt-month').textContent = usd ? `$${(total * usd * 30).toFixed(2)}` : `${(total * 30 * 1e8).toFixed(0)} sats`;
  $('#pt-month-sub').textContent = `${(total * 30 * 1e8).toFixed(0)} sats over 30 days`;
  const zp = LAST_EARN?.sources?.find(x => x.name === 'zpool');
  const zRate = rows.filter(([d, p]) => !(d === 'cpu' && p.algo === 'randomx')).reduce((t, [, p]) => t + (p.ranking.find(x => x.algo === p.algo)?.btcPerDay ?? 0), 0)
    + others.filter(o => o.algo !== 'randomx').reduce((t, o) => t + (o.sats ?? 0) / 1e8, 0);
  const days = zp && zRate > 0 ? Math.max(0, (zp.threshold - zp.pending) / zRate) : null;
  $('#pt-payout').textContent = days == null ? '—' : days < 1 ? 'Today' : `~${Math.ceil(days)} days`;
  $('#pt-payout-sub').textContent = zp ? `zpool pays at ${zp.threshold} BTC; ${(100 * zp.pending / zp.threshold).toFixed(1)}% there` : 'Refresh earnings on the Mining page';
  const checked = rows.map(([, p]) => p.checkedAt).filter(Boolean).sort().at(-1);
  $('#profit-src').textContent = `Pay rates: zpool's actual payouts over the last 24 hours (zpool.ca/api/status); RandomX: Monero network difficulty and reward (MoneroOcean) and prices (CoinGecko). Speeds: measured on this PC. Fees already taken off.${checked ? ` Last checked ${new Date(checked).toLocaleTimeString()}.` : ''}`;
  const ex = CONFIG?.autoswitch?.exclude;
  $('#profit-exclude').textContent = ex ? `The auto-switch skips: ${ex.split(',').join(', ')}.` : 'None. The auto-switch considers every algorithm.';
  $('#profit-clear-exclude').hidden = !ex;
}

// ---------- BEAM Intelligence ----------
const aiHistory = [];
// Gemini answers in Markdown; shown as plain text (never HTML), so tidy the common marks.
const plain = t => t.replace(/\*\*(.+?)\*\*/g, '$1').replace(/^#{1,6}\s*/gm, '').replace(/^\s*[-*]\s+/gm, '• ').replace(/^-{3,}\s*$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
async function renderAiStatus() {
  const s = await window.beam.aiStatus();
  $('#ai-status').textContent = !s.hasKey ? 'No Gemini key'
    : `${s.requests} asked today · ${s.left != null ? `${s.left} of ${s.limit} free questions left on ${s.model} (resets midnight Pacific)` : 'Google shows the exact daily limit once you reach it; then it appears here'}`;
  $('#ai-note').textContent = !s.hasKey ? 'Add your free Gemini API key in Settings (get one at aistudio.google.com) to use BEAM Intelligence.'
    : s.consent ? 'It can see your hashrates, auto-switch tables, earnings and hardware (never your address or key).'
    : 'It can\'t see your mining stats yet, so answers are general. Allow it in Settings > Privacy for advice about your own PC.';
  $('#ai-form').querySelector('button').disabled = !s.hasKey;
  $('#ai-quick').querySelectorAll('button').forEach(b => { b.disabled = !s.hasKey; });
}
function aiMsg(role, text) {
  const m = el('div', { class: `ai-msg ${role}`, text: plain(text) });
  $('#ai-log').append(m); m.scrollIntoView({ block: 'end' });
  return m;
}
function aiProposal(p) {
  if (p.error) { aiMsg('note', `(A suggestion couldn't be used: ${p.error})`); return; }
  const msg = el('span', { class: 'form-msg' });
  const apply = el('button', { class: 'btn primary', text: 'Apply' });
  const box = el('div', { class: 'ai-msg ai-prop' }, el('strong', { text: `Suggestion: ${p.label}` }), el('div', { class: 'muted', text: p.reason }),
    el('div', { class: 'muted small', text: p.when }), el('div', { class: 'form-actions' }, apply, msg));
  apply.addEventListener('click', async () => {
    apply.disabled = true;
    try { CONFIG = await window.beam.aiApply(p.id); fillSettings(); msg.textContent = 'Applied'; renderProfit(); }
    catch (err) { msg.textContent = ipcMsg(err); apply.disabled = false; }
  });
  $('#ai-log').append(box); box.scrollIntoView({ block: 'end' });
}
async function askAi(question) {
  if (!question.trim()) return;
  aiMsg('user', question);
  const wait = aiMsg('model', 'Thinking…');
  $('#ai-form').querySelector('button').disabled = true;
  try {
    const r = await window.beam.aiAsk({ question, history: aiHistory.slice(-12) });
    wait.textContent = plain(r.text || 'Here is a suggestion:');
    r.proposals.forEach(aiProposal);
    aiHistory.push({ role: 'user', text: question }, { role: 'model', text: r.text || '' });
  } catch (err) { wait.textContent = ipcMsg(err); wait.classList.add('err'); }
  renderAiStatus();
}
function wireIntel() {
  $('#ai-form').addEventListener('submit', e => { e.preventDefault(); const q = e.target.elements.q.value; e.target.elements.q.value = ''; askAi(q); });
  $('#ai-quick').querySelectorAll('button').forEach(b => b.addEventListener('click', () => askAi(b.dataset.q)));
  $('#profit-clear-exclude').addEventListener('click', async () => { CONFIG = await window.beam.setConfig({ 'autoswitch.exclude': null }); fillSettings(); renderProfit(); });
}

function wireMining() {
  window.beam.cachedEarnings().then(renderEarnings);
  refreshEarnings();
  setInterval(refreshEarnings, 10 * 60 * 1000);
  $('#earn-refresh').addEventListener('click', refreshEarnings);
  const form = $('#mine-form');
  if (CONFIG.mining?.address) form.address.value = CONFIG.mining.address;
  if (CONFIG.mining?.worker) form.worker.value = CONFIG.mining.worker;
  form.consent.checked = Boolean(CONFIG.mining?.consented);
  $('#engine-install').addEventListener('click', async () => {
    $('#engine-install').disabled = true;
    $('#engine-msg').textContent = 'Downloading the engines and checking their SHA-256…';
    let failed = null;
    try { await window.beam.installEngine(); } catch (err) { failed = ipcMsg(err); }
    $('#engine-install').disabled = false;
    const e = await renderEngine();
    if (failed) $('#engine-msg').textContent = failed;
    else if (e.state === 'ready') $('#engine-msg').textContent = 'Verified against XMRig\'s published SHA-256. Ready.';
  });
  $('#hp-enable').addEventListener('click', async () => {
    $('#hp-enable').disabled = true;
    $('#engine-msg').textContent = 'Windows is asking for admin approval. If you don\'t see it, click the flashing shield icon on your taskbar.';
    const r = await window.beam.enableHugePages();
    $('#hp-enable').disabled = r === 'granted';
    renderHugePages(await window.beam.hugePagesStatus());
    $('#engine-msg').textContent = {
      granted: 'Done. Sign out of Windows and back in (or restart the PC), then start mining: huge pages will be on.',
      cancelled: 'The Windows admin prompt was closed or declined. Click the button again and choose Yes.',
    }[r] || 'Windows could not apply the setting. Try again, or set "Lock pages in memory" for your account in Local Security Policy.';
  });
  $('#engine-allow').addEventListener('click', async () => {
    const folder = await window.beam.allowEngineInDefender();
    if (folder) $('#engine-msg').textContent = `Approve the Windows prompt to exclude ${folder}, then click Download again.`;
  });
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    $('#mine-msg').textContent = $('#engine-install').hidden ? 'Starting…' : 'Downloading and verifying the engines, then starting (about a minute)…';
    try {
      const m = await window.beam.startMining({ address: form.address.value.trim(), worker: form.worker.value.trim(), useCpu: form.useCpu.checked, useGpu: form.useGpu.checked && !$('#use-gpu-row').hidden });
      $('#mine-msg').textContent = '';
      renderMining(m);
    } catch (err) { $('#mine-msg').textContent = ipcMsg(err); }
    renderEngine();
  });
  $('#mine-stop').addEventListener('click', async () => { renderMining(await window.beam.stopMining()); $('#mine-msg').textContent = 'Stopped.'; });
  window.addEventListener('hashchange', () => { if (location.hash === '#mining') renderEngine(); });
  if (location.hash === '#mining') renderEngine();
}

// ---------- Transparency ----------
async function renderNetwork() {
  renderUpdate(await window.beam.updateStatus());
  const log = await window.beam.networkLog();
  $('#net-empty').hidden = log.length > 0;
  $('#net-table').hidden = log.length === 0;
  $('#net-table tbody').replaceChildren(...log.slice().reverse().map(r => el('tr', {},
    el('td', { text: new Date(r.at).toLocaleTimeString() }), el('td', { text: r.purpose ?? r.method }),
    el('td', {}, el('code', { text: r.url })),
    el('td', {}, el('span', { class: `tag ${r.action === 'allowed' ? 'supported' : 'unsupported'}`, text: r.status ? `${r.action} · ${r.status}` : r.action })))));
}

// ---------- Device ----------
async function renderDevice() {
  const d = await window.beam.deviceInfo();
  const name = $('#device-form').elements['device.name'];
  name.value = d.name ?? ''; name.placeholder = d.hostname; // the computer's name is only a hint: saving the empty box must not store it
  kv($('#device-kv'), [['Computer name', d.hostname], ['Device ID', d.id]]);
}

// ---------- Settings ----------
let CONFIG = null;

function fillSettings() {
  for (const input of $('#limits-form').elements) {
    if (!input.name) continue;
    const v = input.name.split('.').reduce((o, k) => o?.[k], CONFIG);
    input.value = v ?? '';
  }
  document.querySelectorAll('[data-setting]').forEach(cb => {
    cb.checked = Boolean(cb.dataset.setting.split('.').reduce((o, k) => o?.[k], CONFIG));
  });
  for (const k of ['useCpu', 'useGpu']) $('#mine-form')[k].checked = CONFIG.mining?.[k] ?? true; // an applied suggestion may have changed them
}

function flash(node, text, kind) {
  node.textContent = text; node.className = `form-msg ${kind}`;
  clearTimeout(node._t); node._t = setTimeout(() => { node.textContent = ''; }, 4000);
}

async function refreshKeyStatus() {
  const s = await window.beam.secretStatus();
  $('#key-status').replaceChildren(el('span', { class: `tag ${s.gemini ? 'supported' : 'plain'}`, text: s.gemini ? 'Key saved (encrypted)' : 'No key saved' }));
  if (!s.encryptionAvailable) $('#key-status').append(' ', el('span', { class: 'tag unsupported', text: 'Windows encryption unavailable' }));
}

function wireSettings() {
  $('#limits-form').addEventListener('submit', async e => {
    e.preventDefault();
    const patch = {};
    for (const input of e.target.elements) {
      if (!input.name) continue;
      patch[input.name] = input.value === '' ? null : Number(input.value);
    }
    try { CONFIG = await window.beam.setConfig(patch); fillSettings(); flash($('#limits-msg'), 'Saved', 'ok'); }
    catch (err) { flash($('#limits-msg'), String(err.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err'); }
  });
  document.querySelectorAll('[data-setting]').forEach(cb => cb.addEventListener('change', async () => {
    if (cb.dataset.setting === 'privacy.aiShareMiningData') aiHistory.length = 0; // earlier answers can hold your numbers
    try { CONFIG = await window.beam.setConfig({ [cb.dataset.setting]: cb.checked }); }
    catch { cb.checked = !cb.checked; }
  }));
  $('#key-form').addEventListener('submit', async e => {
    e.preventDefault();
    const input = e.target.elements.key;
    try { await window.beam.setGeminiKey(input.value); input.value = ''; flash($('#key-msg'), 'Saved', 'ok'); }
    catch (err) { flash($('#key-msg'), String(err.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err'); }
    refreshKeyStatus();
  renderDevice();
  });
  $('#update-check').addEventListener('click', async () => renderUpdate(await window.beam.checkForUpdates()));
  $('#update-install').addEventListener('click', async () => { try { await window.beam.installUpdate(); } catch { renderUpdate(await window.beam.updateStatus()); } });
  $('#device-form').addEventListener('submit', async e => {
    e.preventDefault();
    const name = e.target.elements['device.name'].value.trim();
    try { CONFIG = await window.beam.setConfig({ 'device.name': name || null }); flash($('#device-msg'), 'Saved', 'ok'); renderDevice(); }
    catch (err) { flash($('#device-msg'), 'Use 1 to 64 normal characters', 'err'); }
  });
  $('#key-clear').addEventListener('click', async () => { await window.beam.clearGeminiKey(); flash($('#key-msg'), 'Removed', 'ok'); refreshKeyStatus(); });
}

// ---------- Updates ----------
const UPDATE_TAG = { 'up-to-date': 'supported', ready: 'supported', available: 'limited', downloading: 'limited', checking: 'plain', idle: 'plain', error: 'unsupported' };
function renderUpdate(u) {
  const label = { idle: 'Not checked yet', checking: 'Checking…', 'up-to-date': 'Up to date', available: 'Update available', downloading: 'Downloading', ready: 'Ready to install', error: 'Update problem' }[u.status] ?? u.status;
  $('#update-status').replaceChildren(el('span', { class: `tag ${UPDATE_TAG[u.status] ?? 'plain'}`, text: label }), ' ',
    el('span', { class: 'muted small', text: u.message ?? (u.kind === 'source' ? 'Running from source: automatic installs are off.' : '') }),
    u.source === 'local' ? el('div', { class: 'sub', text: 'Update source: local developer build folder (signed builds only).' }) : '');
  $('#update-install').hidden = u.status !== 'ready';
  $('#update-pill').hidden = u.status !== 'ready';
  if (u.restarting) {
    $('#updating-text').textContent = `Installing version ${u.latest} (verified with the BEAM signature).`;
  }
  $('#updating').hidden = !u.restarting;
}

// ---------- Boot ----------
async function boot() {
  buildNav();
  window.addEventListener('hashchange', showPage);
  try { SIGNED_IN = (await window.beam.accountStatus(true)).joined; } catch { SIGNED_IN = false; }
  document.body.classList.toggle('gated', !SIGNED_IN);
  showPage();
  wireSettings();

  const info = await window.beam.appInfo();
  $('#version').textContent = `v${info.version} · Preview`;
  kv($('#data-paths'), [['Settings file', info.configFile], ['Data folder', info.dataDir], ['Stored secrets (encrypted)', 'Gemini API key, account key, a copy of your payout address']]);
  $('#open-data').addEventListener('click', () => window.beam.openDataFolder());

  CONFIG = await window.beam.getConfig();
  fillSettings();
  refreshKeyStatus();
  renderDevice();
  wireMining();
  wireIntel();
  wireAnalytics();
  wireAccount();

  try {
    renderHardware(await window.beam.hardware());
  } catch (err) {
    $('#hw-detected-at').textContent = `Hardware detection failed: ${err.message}. The rest of the app still works.`;
  }
  $('#redetect').addEventListener('click', async () => {
    $('#hw-detected-at').textContent = 'Scanning…';
    renderHardware(await window.beam.redetect());
  });

  if (!CONFIG.firstRunComplete) $('#welcome').hidden = false;
  $('#welcome-done').addEventListener('click', async () => {
    CONFIG = await window.beam.setConfig({ firstRunComplete: true });
    $('#welcome').hidden = true;
  });

  tick();
  setInterval(tick, 2000);
  // Own fast loop, so the 'Updating' notice shows before the app closes for an update.
  setInterval(async () => { const u = await window.beam.updateStatus(); if (u.restarting || !$('#updating').hidden) renderUpdate(u); }, 700);
}

boot();

// macOS: swap Windows-specific wording for the Mac's (elements carry their Mac text in data-mac).
window.beam.deviceInfo().then(d => {
  if (d.platform !== 'darwin') return;
  document.body.classList.add('mac');
  for (const n of document.querySelectorAll('[data-mac]')) n.textContent = n.dataset.mac;
}).catch(() => {});
