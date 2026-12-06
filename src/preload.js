'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const call = channel => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('longhand', {
  boot: call('boot'),

  listDocs: call('docs:list'),
  openDoc: call('docs:open'),
  newDoc: call('docs:new'),
  saveDoc: call('docs:save'),
  // Used while the window is closing, when there is no time to wait for an async reply.
  saveDocSync: doc => ipcRenderer.sendSync('docs:saveSync', doc),
  deleteDoc: call('docs:delete'),
  listDeleted: call('docs:deleted'),
  restoreDeleted: call('docs:restoreDeleted'),

  listVersions: call('versions:list'),
  readVersion: call('versions:read'),
  restoreVersion: call('versions:restore'),
  backUpNow: call('versions:now'),

  setSettings: call('settings:set'),
  chooseBackupFolder: call('backups:choose'),
  resetBackupFolder: call('backups:reset'),
  reveal: call('reveal'),
  exportDoc: call('export'),
  openExternal: call('openExternal'),
  copyRich: call('clipboard:write'),
  timerDone: call('timer:done'),
  setApiKey: call('ai:setKey'),
  suggest: call('ai:suggest'),

  onMenu: fn => ipcRenderer.on('menu', (_e, action, arg) => fn(action, arg)),
  onSettings: fn => ipcRenderer.on('settings', (_e, settings, info) => fn(settings, info)),
});
