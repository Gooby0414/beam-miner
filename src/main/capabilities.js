// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 BEAM
//
// Pure logic: hardware inventory -> which mining algorithms this machine can run,
// safe default resource limits, and plain-language recommendations.
// No I/O here so it is fully unit-testable.

/**
 * Algorithm registry. Requirements are deliberately conservative; real support is
 * confirmed by benchmarking in Phase 2. VRAM figures are approximate DAG/dataset sizes
 * at time of writing and grow over time for DAG-based algorithms.
 */
const ALGORITHMS = [
  {
    id: 'randomx', name: 'RandomX', device: 'cpu', coins: ['XMR'],
    engine: 'XMRig (GPL-3.0, open source)', engineStatus: 'planned-phase-2',
  },
  {
    id: 'ghostrider', name: 'GhostRider', device: 'cpu', coins: ['RTM'],
    engine: 'XMRig (GPL-3.0, open source)', engineStatus: 'planned-phase-2',
  },
  {
    id: 'kawpow', name: 'KawPow', device: 'gpu', coins: ['RVN'], vendors: ['nvidia', 'amd'], minVramMB: 4096,
    engine: 'XMRig + xmrig-cuda / OpenCL (open source)', engineStatus: 'under-evaluation',
  },
  {
    id: 'autolykos2', name: 'Autolykos v2', device: 'gpu', coins: ['ERG'], vendors: ['nvidia', 'amd'], minVramMB: 4096,
    engine: 'No open-source engine selected yet (closed-source candidates charge dev fees)', engineStatus: 'under-evaluation',
  },
  {
    id: 'etchash', name: 'Etchash', device: 'gpu', coins: ['ETC'], vendors: ['nvidia', 'amd'], minVramMB: 4096,
    engine: 'No open-source engine selected yet (closed-source candidates charge dev fees)', engineStatus: 'under-evaluation',
  },
];

const MB = 1024 * 1024;

function assessCpuAlgo(algo, hw) {
  const reasons = [];
  let status = 'supported';
  const arch = hw.os?.arch;
  if (arch && !['x64', 'arm64'].includes(arch)) {
    return { status: 'unsupported', reasons: [`CPU architecture ${arch} is not supported by XMRig builds`] };
  }
  if (algo.id === 'randomx') {
    const totalMB = (hw.memory?.total ?? 0) / MB;
    // RandomX fast mode needs ~2080 MB dataset + 256 MB cache.
    if (totalMB < 4096) {
      status = 'limited';
      reasons.push('Under 4 GB RAM: only RandomX light mode is practical (much slower).');
    }
    if (hw.cpu?.aes === false) {
      status = 'limited';
      reasons.push('No hardware AES (AES-NI) detected: RandomX will run with software AES (slower).');
    } else if (hw.cpu?.aes == null) {
      reasons.push('Hardware AES could not be read from the system; XMRig reports it when mining starts.');
    }
  }
  if (!reasons.length) reasons.push('CPU meets the requirements.');
  return { status, reasons };
}

function assessGpuAlgo(algo, gpu) {
  if (!algo.vendors.includes(gpu.vendor)) {
    return { status: 'unsupported', reasons: [`${gpu.vendor === 'intel' ? 'Intel' : 'This'} GPU is not supported for ${algo.name} yet.`] };
  }
  if (gpu.vramMB == null) {
    return { status: 'limited', reasons: ['VRAM size unknown; a benchmark will confirm support.'] };
  }
  if (gpu.vramMB < algo.minVramMB) {
    return { status: 'unsupported', reasons: [`Needs about ${algo.minVramMB / 1024} GB VRAM; this GPU has ${(gpu.vramMB / 1024).toFixed(1)} GB.`] };
  }
  return { status: 'supported', reasons: [`${(gpu.vramMB / 1024).toFixed(1)} GB VRAM meets the ~${algo.minVramMB / 1024} GB requirement.`] };
}

/** One row per (algorithm, device). */
function assessCapabilities(hw) {
  const rows = [];
  for (const algo of ALGORITHMS) {
    const base = { algorithm: algo.id, name: algo.name, coins: algo.coins, engine: algo.engine, engineStatus: algo.engineStatus };
    if (algo.device === 'cpu') {
      rows.push({ ...base, device: 'CPU', deviceName: hw.cpu?.brand ?? 'CPU', ...assessCpuAlgo(algo, hw) });
    } else {
      for (const gpu of hw.gpus ?? []) {
        rows.push({ ...base, device: `GPU ${gpu.index}`, deviceName: gpu.name, ...assessGpuAlgo(algo, gpu) });
      }
    }
  }
  return rows;
}

/**
 * Safe defaults: leave half the CPU for the user, respect RandomX's ~2 MB L3 per thread,
 * conservative temperature ceilings.
 */
function defaultLimits(hw) {
  const logical = hw.cpu?.threads || 1;
  const l3MB = (hw.cpu?.cacheL3Bytes ?? 0) / MB;
  let threads = Math.max(1, Math.floor(logical / 2));
  if (l3MB > 0) threads = Math.max(1, Math.min(threads, Math.floor(l3MB / 2)));
  // Apple Silicon: the performance cores do nearly all the hashing; the efficiency cores stay free for the user.
  const p = hw.cpu?.performanceCores;
  if (hw.os?.platform === 'darwin' && hw.os?.arch === 'arm64' && p > 0) threads = Math.min(p, logical);
  return {
    cpuThreads: threads,
    cpuMaxTempC: 85,
    gpuMaxTempC: 80,
  };
}

function recommendations(hw, caps) {
  const out = [];
  const ok = caps.filter(c => c.status !== 'unsupported');
  const cpuOk = ok.find(c => c.algorithm === 'randomx');
  if (cpuOk) {
    const lim = defaultLimits(hw);
    out.push(`${hw.cpu?.brand ?? 'Your CPU'}: CPU mining supported. Suggested: ${lim.cpuThreads} of ${hw.cpu?.threads} threads so the computer stays responsive (Settings, Resource limits).`);
  }
  for (const gpu of hw.gpus ?? []) {
    const g = ok.filter(c => c.deviceName === gpu.name && c.device === `GPU ${gpu.index}`);
    if (g.length) out.push(`${gpu.name}: GPU mining supported (${g.map(c => c.name).join(', ')}). The auto-switch picks the best-paying algorithm; estimates don't subtract electricity.`);
    else if (hw.os?.platform === 'darwin') out.push(`${gpu.name}: Mac GPUs have no miner that earns more than it costs, so BEAM mines with the CPU, which Apple chips are good at.`);
    else out.push(`${gpu.name}: no supported GPU workload yet. You can still use CPU mining and every other part of the app.`);
  }
  if (!hw.gpus?.length) out.push('No dedicated GPU detected. CPU-only mining is fully supported.');
  out.push('Nothing mines until you start it on the Mining page.');
  return out;
}

module.exports = { ALGORITHMS, assessCapabilities, defaultLimits, recommendations };
