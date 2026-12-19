'use strict'

// Preload works in an isolated context (contextIsolation: true,
// sandbox: true). The page receives only the narrow shell bridge below.
// `openChat` exists solely for the trusted current-chat Alt+W shortcut.

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('maxShell', {
  minimize: () => ipcRenderer.send('shell:minimize'),
  toggleMaximize: () => ipcRenderer.send('shell:toggle-maximize'),
  close: () => ipcRenderer.send('shell:close'),
  isMaximized: () => ipcRenderer.invoke('shell:is-maximized'),
  onMaximizeChanged: (cb) => {
    ipcRenderer.on('shell:maximize-changed', (_e, max) => cb(!!max))
  },
  // Непрочитанные СООБЩЕНИЯ (считает инжект в странице) + готовые иконки трея.
  // Только приём числа внутрь; страница не может ничего запросить/сделать.
  setUnread: (payload) => ipcRenderer.send('shell:unread-messages', payload),
  // Alt+W opens the current trusted chat in a separate window.
  openChat: (url, title) => ipcRenderer.send('shell:open-chat', url, title),
  show: () => ipcRenderer.send('shell:show')
})
