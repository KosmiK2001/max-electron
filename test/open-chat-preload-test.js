'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')

test('preload exposes the narrow openChat bridge and forwards URL/title', () => {
  let exposed = null
  const sent = []
  const electron = {
    contextBridge: { exposeInMainWorld: (_name, api) => { exposed = api } },
    ipcRenderer: {
      send: (...args) => sent.push(args),
      invoke: async () => false,
      on: () => {}
    }
  }
  const source = fs.readFileSync(path.join(__dirname, '../app/preload.js'), 'utf8')
  vm.runInNewContext(source, { require: name => {
    assert.equal(name, 'electron')
    return electron
  } })

  assert.equal(typeof exposed.openChat, 'function')
  exposed.openChat('https://web.max.ru/-42?message=3', 'Test chat')
  assert.deepEqual(sent, [['shell:open-chat', 'https://web.max.ru/-42?message=3', 'Test chat']])
})
