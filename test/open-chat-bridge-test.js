'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')

function loadExposedMaxShell () {
  const exposed = {}
  const sent = []
  const ipcRenderer = {
    send: (...args) => sent.push(args),
    invoke: async () => false,
    on: () => {}
  }
  const electron = {
    contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api } },
    ipcRenderer
  }
  const source = fs.readFileSync(path.join(__dirname, '../app/preload.js'), 'utf8')
  vm.runInNewContext(source, { require: name => {
    assert.equal(name, 'electron')
    return electron
  } })
  return { maxShell: exposed.maxShell, sent }
}

test('main injects the Alt+W handler into MAX webContents on page load', () => {
  const main = fs.readFileSync(path.join(__dirname, '../app/main.js'), 'utf8')
  const inject = main.slice(main.indexOf('function injectTitlebar'), main.indexOf('function injectNotifDedupe'))
  assert.match(inject, /openChatDevtoolsScript\(state\.config\.openChatShortcut\)/)
  assert.match(main, /openChatShortcut:\s*true/)
})

test('main imports fs and validates the chat URL before creating the window', () => {
  const main = fs.readFileSync(path.join(__dirname, '../app/main.js'), 'utf8')
  assert.match(main, /require\('fs'\)/)
  assert.match(main, /const \{[^}]*chatUrlFrom[^}]*\} = require\('\.\/features'\)/)
  assert.match(main, /const target = chatUrlFrom\(url\)/)
  assert.match(main, /ipcMain\.on\('shell:open-chat'/)
  assert.match(main, /openChatWindow\(target, title\)/)
  assert.equal((main.match(/function settingsSubmenu\s*\(/g) || []).length, 1)
  assert.equal((main.match(/function refreshMenus\s*\(/g) || []).length, 1)
  assert.equal((main.match(/function setTheme\s*\(/g) || []).length, 1)
  assert.equal((main.match(/function setOpenChatShortcut\s*\(/g) || []).length, 1)
  assert.equal((main.match(/function buildTrayMenu\s*\(/g) || []).length, 1)
  assert.equal((main.match(/function buildAppMenu\s*\(/g) || []).length, 1)
})

test('preload exposes the Alt+W openChat call and sends its payload to the main process', () => {
  const { maxShell, sent } = loadExposedMaxShell()
  assert.equal(typeof maxShell.openChat, 'function')
  maxShell.openChat('https://web.max.ru/-44?x=1', 'Chat title')
  assert.deepEqual(sent, [['shell:open-chat', 'https://web.max.ru/-44?x=1', 'Chat title']])
})
