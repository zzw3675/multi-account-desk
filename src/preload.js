'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  list: () => ipcRenderer.invoke('accounts:list'),
  create: (input) => ipcRenderer.invoke('accounts:create', input),
  createBatch: (input) => ipcRenderer.invoke('accounts:createBatch', input),
  update: (id, input) => ipcRenderer.invoke('accounts:update', id, input),
  remove: (id) => ipcRenderer.invoke('accounts:delete', id),
  reorder: (ids) => ipcRenderer.invoke('accounts:reorder', ids),
  activate: (id) => ipcRenderer.send('accounts:activate', id),
  nav: (action) => ipcRenderer.send('view:nav', action),
  clearData: (id) => ipcRenderer.invoke('accounts:clearData', id),
  testIp: (id) => ipcRenderer.invoke('accounts:testIp', id),
  testProxy: (proxy) => ipcRenderer.invoke('proxy:test', proxy),
  poolImport: (text) => ipcRenderer.invoke('pool:import', text),
  poolRemove: (proxy) => ipcRenderer.invoke('pool:remove', proxy),
  poolClearUnused: () => ipcRenderer.invoke('pool:clearUnused'),
  poolTestAll: () => ipcRenderer.invoke('pool:testAll'),
  poolAssign: (mode) => ipcRenderer.invoke('pool:assign', mode),
  poolSwap: (id) => ipcRenderer.invoke('pool:swap', id),
  regenFingerprint: (id) => ipcRenderer.invoke('accounts:regenFingerprint', id),
  setAutoAssign: (v) => ipcRenderer.invoke('settings:setAutoAssign', v),
  setDensity: (v) => ipcRenderer.invoke('settings:setDensity', v),
  backup: () => ipcRenderer.invoke('data:backup'),
  restore: () => ipcRenderer.invoke('data:restore'),
  checkUpdate: () => ipcRenderer.invoke('app:checkUpdate'),
  downloadUpdate: (info) => ipcRenderer.invoke('app:downloadUpdate', info),
  openRelease: (url) => ipcRenderer.invoke('app:openRelease', url),
  setSidebarWidth: (w) => ipcRenderer.send('layout:sidebar', w),
  onUpdated: (fn) => ipcRenderer.on('accounts:updated', (_e, data) => fn(data)),
  onToast: (fn) => ipcRenderer.on('toast', (_e, msg) => fn(msg)),
});
