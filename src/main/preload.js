// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 BEAM
// The only bridge between the UI and the main process. The UI has no Node access.
const { contextBridge, ipcRenderer } = require('electron');

const call = channel => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('beam', {
  history: hours => ipcRenderer.invoke('history:get', hours),
  accountStatus: quick => ipcRenderer.invoke('account:status', { quick: Boolean(quick) }),
  accountJoin: (address, password) => ipcRenderer.invoke('account:join', { address, password }),
  accountLeave: () => ipcRenderer.invoke('account:leave'),
  accountLan: on => ipcRenderer.invoke('account:lan', on),
  accountBlock: id => ipcRenderer.invoke('account:block', id),
  accountUnblock: id => ipcRenderer.invoke('account:unblock', id),
  appInfo: call('app:info'),
  hardware: call('hw:detect'),
  redetect: call('hw:redetect'),
  telemetry: call('hw:telemetry'),
  getConfig: call('config:get'),
  setConfig: call('config:set'),
  secretStatus: call('secret:status'),
  setGeminiKey: call('secret:setGemini'),
  clearGeminiKey: call('secret:clearGemini'),
  networkLog: call('net:log'),
  openDataFolder: call('app:openData'),
  updateStatus: call('update:status'),
  checkForUpdates: call('update:check'),
  installUpdate: call('update:install'),
  deviceInfo: call('device:info'),
  engineStatus: call('engine:status'),
  installEngine: call('engine:install'),
  allowEngineInDefender: call('engine:allowDefender'),
  hugePagesStatus: call('engine:hugePages'),
  enableHugePages: call('engine:enableHugePages'),
  cachedEarnings: call('earnings:cached'),
  refreshEarnings: call('earnings:refresh'),
  minerStatus: call('miner:status'),
  startMining: call('miner:start'),
  stopMining: call('miner:stop'),
  aiStatus: call('ai:status'),
  aiAsk: call('ai:ask'),
  aiApply: call('ai:apply'),
});
