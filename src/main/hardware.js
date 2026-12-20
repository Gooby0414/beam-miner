// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 BEAM
//
// Hardware detection and live telemetry.
// - CPU / RAM / OS / non-NVIDIA GPUs: systeminformation (MIT), which reads WMI locally.
// - NVIDIA GPUs: nvidia-smi (ships with the NVIDIA driver). Read-only queries, no settings changed.
// - AMD live telemetry: not yet implemented (needs ADLX integration, see docs/ROADMAP.md).
// Nothing here touches the network.

const si = require('systeminformation');
const { execFile } = require('node:child_process');
const path = require('node:path');
const { promisify } = require('node:util');
const run = promisify(execFile);

const NVSMI_FIELDS = [
  'index', 'name', 'uuid', 'memory.total', 'memory.used', 'utilization.gpu',
  'temperature.gpu', 'power.draw', 'power.limit', 'fan.speed', 'clocks.sm', 'driver_version',
];

const num = s => { const n = parseFloat(s); return Number.isFinite(n) ? n : null; };

/** Parse `nvidia-smi --format=csv,noheader,nounits`. "[N/A]" fields become null. */
function parseNvidiaSmi(csv) {
  return csv.trim().split(/\r?\n/).filter(Boolean).map(line => {
    const v = line.split(',').map(s => s.trim());
    return {
      index: num(v[0]), name: v[1], uuid: v[2], vramTotalMB: num(v[3]), vramUsedMB: num(v[4]),
      utilPct: num(v[5]), tempC: num(v[6]), powerW: num(v[7]), powerLimitW: num(v[8]),
      fanPct: num(v[9]), smClockMHz: num(v[10]), driver: v[11] ?? null,
    };
  });
}

async function queryNvidia() {
  try {
    // Full path: a bare name can run a nvidia-smi.exe planted in the current folder. The driver installs it in System32.
    const sys = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'nvidia-smi.exe');
    if (process.platform !== 'win32' || !require('node:fs').existsSync(sys)) return null; // no NVIDIA driver (and never on a Mac)
    const { stdout } = await run(sys,
      [`--query-gpu=${NVSMI_FIELDS.join(',')}`, '--format=csv,noheader,nounits'],
      { timeout: 5000, windowsHide: true });
    return parseNvidiaSmi(stdout);
  } catch {
    return null; // no NVIDIA driver / no NVIDIA GPU
  }
}

function classifyVendor(text = '') {
  if (/nvidia|geforce|quadro|tesla|rtx/i.test(text)) return 'nvidia';
  if (/amd|radeon|advanced micro|\bati\b/i.test(text)) return 'amd';
  if (/intel/i.test(text)) return 'intel';
  return 'other';
}

const VIRTUAL_ADAPTER = /basic display|basic render|virtual|parsec|remote|indirect/i;

/** Merge WMI controllers with authoritative nvidia-smi data. */
function mergeGpus(controllers, nvidia) {
  const gpus = [];
  for (const g of nvidia ?? []) {
    gpus.push({ vendor: 'nvidia', name: g.name, vramMB: g.vramTotalMB, driver: g.driver, uuid: g.uuid, telemetry: 'nvidia-smi' });
  }
  for (const c of controllers ?? []) {
    const vendor = classifyVendor(`${c.vendor} ${c.model}`);
    if (vendor === 'nvidia' && nvidia?.length) continue; // already covered, with correct VRAM
    if (VIRTUAL_ADAPTER.test(c.model ?? '')) continue;
    if (vendor === 'other' && !c.vram) continue;
    gpus.push({
      vendor, name: c.model, vramMB: c.vram || null, driver: c.driverVersion || null,
      telemetry: vendor === 'nvidia' ? 'unavailable (nvidia-smi not found)' : 'not yet implemented',
    });
  }
  return gpus.map((g, index) => ({ index, ...g }));
}

function aesSupport(flags, platform, arch = process.arch) {
  if (/(^|\s)aes(\s|$)/.test(flags)) return true;
  if (platform === 'darwin' && arch === 'arm64') return true; // every Apple Silicon chip has the ARMv8 AES instructions
  return platform === 'windows' ? null : false;
}

async function detect() {
  const [cpu, flags, mem, graphics, os, temp] = await Promise.all([
    si.cpu(), si.cpuFlags(), si.mem(), si.graphics(), si.osInfo(), si.cpuTemperature().catch(() => null),
  ]);
  const nvidia = await queryNvidia();
  let pCores = cpu.performanceCores || null;
  if (!pCores && os.platform === 'darwin' && os.arch === 'arm64') { // fallback when the I/O registry doesn't list CPU clusters
    pCores = await run('/usr/sbin/sysctl', ['-n', 'hw.perflevel0.physicalcpu'], { timeout: 3000 }).then(r => parseInt(r.stdout, 10) || null).catch(() => null);
  }
  return {
    detectedAt: new Date().toISOString(),
    os: { platform: os.platform, distro: os.distro, release: os.release, arch: os.arch },
    cpu: {
      brand: `${cpu.manufacturer} ${cpu.brand}`.trim(), vendor: cpu.vendor,
      cores: cpu.physicalCores, threads: cpu.cores, baseGHz: cpu.speed,
      cacheL3Bytes: cpu.cache?.l3 ?? null,
      performanceCores: pCores, // Apple Silicon P-cores
      // Windows exposes only a partial flag list, so a missing "aes" there means "unknown", not "absent".
      aes: aesSupport(flags, os.platform),
      tempAvailable: Number.isFinite(temp?.main),
    },
    memory: { total: mem.total },
    gpus: mergeGpus(graphics.controllers, nvidia),
  };
}

/** Lightweight snapshot for the 2-second UI refresh. */
async function telemetry(cpuTempAvailable) {
  const [load, mem, nvidia, temp] = await Promise.all([
    si.currentLoad(), si.mem(), queryNvidia(),
    cpuTempAvailable ? si.cpuTemperature().catch(() => null) : null,
  ]);
  return {
    at: new Date().toISOString(),
    cpu: { loadPct: load.currentLoad, tempC: Number.isFinite(temp?.main) ? temp.main : null },
    memory: { total: mem.total, used: mem.active, available: mem.available },
    nvidia: nvidia ?? [],
  };
}

module.exports = { detect, telemetry, parseNvidiaSmi, classifyVendor, mergeGpus, aesSupport };
