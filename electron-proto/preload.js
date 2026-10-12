'use strict'
const { contextBridge, ipcRenderer } = require('electron')

// The browser UI sees only this narrow surface, never ipcRenderer itself.
contextBridge.exposeInMainWorld('drift', {
  newTab: (url) => ipcRenderer.invoke('tab:new', url),
  closeTab: (id) => ipcRenderer.invoke('tab:close', id),
  activate: (id) => ipcRenderer.invoke('tab:activate', id),
  go: (url) => ipcRenderer.invoke('tab:go', url),
  back: () => ipcRenderer.invoke('tab:back'),
  forward: () => ipcRenderer.invoke('tab:forward'),
  reload: () => ipcRenderer.invoke('tab:reload'),
  devtools: () => ipcRenderer.invoke('tab:devtools'),
  getState: () => ipcRenderer.invoke('tabs:get'),
  metrics: () => ipcRenderer.invoke('metrics'),
  onState: (cb) => {
    const h = (_e, s) => cb(s)
    ipcRenderer.on('tabs:state', h)
    return () => ipcRenderer.removeListener('tabs:state', h)
  },
})
