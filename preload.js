'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const operator = {
  status: () => ipcRenderer.invoke('operator:status'),
  start: (goal) => ipcRenderer.invoke('operator:start', { goal }),
  interject: (text) => ipcRenderer.invoke('operator:interject', text),
  stop: () => ipcRenderer.invoke('operator:stop'),
  hide: () => ipcRenderer.send('operator:hide'),
  toggle: () => ipcRenderer.invoke('operator:toggle'),
  onStatus: (cb) => { const fn = (_e, s) => cb(s); ipcRenderer.on('operator-status', fn); return () => ipcRenderer.removeListener('operator-status', fn); },
};

contextBridge.exposeInMainWorld('dsapi', {
  operator,
  getConfig: () => ipcRenderer.invoke('cfg:get'),
  saveConfig: (c) => ipcRenderer.invoke('cfg:save', c),
  previewHotwords: (c) => ipcRenderer.invoke('hotwords:preview', c),
  resizeIndicator: (h) => ipcRenderer.send('indicator:resize', h),
  getRuntime: () => ipcRenderer.invoke('runtime:get'),
  startRun: () => ipcRenderer.invoke('run:start'),
  stopRun: () => ipcRenderer.invoke('run:stop'),
  interject: (text) => ipcRenderer.invoke('interject', text),
  getOperatorStatus: () => ipcRenderer.invoke('operator:status'),
  openSettings: () => ipcRenderer.invoke('settings:open'),
  getIndicatorVisible: () => ipcRenderer.invoke('indicator:get'),
  toggleIndicator: () => ipcRenderer.invoke('indicator:toggle'),
  getPermissions: () => ipcRenderer.invoke('perm:get'),
  openPermission: (which) => ipcRenderer.invoke('perm:open', which),
  getAllPermissions: () => ipcRenderer.invoke('perm:getAll'),
  requestPermission: (which) => ipcRenderer.invoke('perm:request', which),
  closePermissions: () => ipcRenderer.invoke('perm:closeWin'),
  onStatus: (cb) => { const fn = (_e, s) => cb(s); ipcRenderer.on('status', fn); return () => ipcRenderer.removeListener('status', fn); },
  onLog: (cb) => { const fn = (_e, l) => cb(l); ipcRenderer.on('log', fn); return () => ipcRenderer.removeListener('log', fn); },
  onInterjection: (cb) => { const fn = (_e, i) => cb(i); ipcRenderer.on('interjection', fn); return () => ipcRenderer.removeListener('interjection', fn); },
  onStep: (cb) => { const fn = (_e, d) => cb(d); ipcRenderer.on('step', fn); return () => ipcRenderer.removeListener('step', fn); },
  onPlan: (cb) => { const fn = (_e, d) => cb(d); ipcRenderer.on('plan', fn); return () => ipcRenderer.removeListener('plan', fn); },
  onVoice: (cb) => { const fn = (_e, v) => cb(v); ipcRenderer.on('voice', fn); return () => ipcRenderer.removeListener('voice', fn); },
  onConfig: (cb) => { const fn = (_e, c) => cb(c); ipcRenderer.on('config', fn); return () => ipcRenderer.removeListener('config', fn); },
  onIndicatorVisible: (cb) => { const fn = (_e, v) => cb(v); ipcRenderer.on('indicator-visible', fn); return () => ipcRenderer.removeListener('indicator-visible', fn); },
});
