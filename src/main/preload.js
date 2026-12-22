'use strict';
// A small, explicit API for the window as window.bhs. Each method resolves to
// { ok: true, value } or { ok: false, error: { message, code, plan } }; app.js turns failures
// back into errors.
const { contextBridge, ipcRenderer } = require('electron');

const METHODS = [
  'info', 'setStartsWithComputer', 'setCheckUpdates',
  'list', 'versions', 'create', 'remove', 'start', 'stop', 'restart', 'status', 'log',
  'settings', 'setSettings', 'command', 'invite', 'save', 'options', 'setOptions', 'copy',
  'importWorld', 'exportWorld', 'backups', 'backup', 'restoreBackup', 'removeBackup',
  'mods', 'setModEnabled', 'removeMod', 'addModFiles', 'browse', 'installMod', 'installPack', 'removePack',
  'planVersion', 'setVersion', 'openFolder', 'openExternal', 'quit',
  'appUpdateState', 'checkAppUpdate', 'downloadAppUpdate', 'installAppUpdate',
];
const EVENTS = ['changed', 'log', 'status', 'progress', 'problem', 'appUpdate', 'quitting'];

const api = {};
for (const m of METHODS) api[m] = (...args) => ipcRenderer.invoke(`bhs:${m}`, ...args);
api.on = (event, cb) => {
  if (!EVENTS.includes(event)) throw new Error(`Unknown event ${event}`);
  const listener = (_e, payload) => cb(payload);
  ipcRenderer.on(`bhs:${event}`, listener);
  return () => ipcRenderer.removeListener(`bhs:${event}`, listener);
};

contextBridge.exposeInMainWorld('bhs', api);
