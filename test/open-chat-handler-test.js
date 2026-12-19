'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { openChatDevtoolsScript } = require('../app/features')

test('injected Alt+W handler opens current MAX chat through maxShell', () => {
  const listeners = {}
  const opened = []
  const context = {
    window: {
      __maxOpenChatShortcut: null,
      addEventListener: (name, fn, capture) => { listeners[name] = { fn, capture } },
      maxShell: { openChat: (...args) => opened.push(args) }
    },
    location: { href: 'https://web.max.ru/-42?m=7' },
    document: { title: 'Chat title' },
    URL
  }
  const script = openChatDevtoolsScript(true)
  assert.doesNotThrow(() => new Function(`return ${script}`))
  assert.equal(vm.runInNewContext(script, context), 'installed')
  assert.equal(listeners.keydown.capture, true)

  let prevented = false
  let stopped = false
  listeners.keydown.fn({
    code: 'KeyW', altKey: true, ctrlKey: false, shiftKey: false, metaKey: false, repeat: false,
    target: { tagName: 'BODY' },
    preventDefault () { prevented = true },
    stopPropagation () { stopped = true }
  })
  assert.deepEqual(opened, [['https://web.max.ru/-42?m=7', 'Chat title']])
  assert.equal(prevented, true)
  assert.equal(stopped, true)
})

test('main injects the shortcut during each page initialization', () => {
  const main = fs.readFileSync(path.join(__dirname, '../app/main.js'), 'utf8')
  const start = main.indexOf('function injectTitlebar')
  const end = main.indexOf('function injectNotifDedupe', start)
  assert.notEqual(start, -1)
  assert.notEqual(end, -1)
  assert.match(main.slice(start, end), /openChatDevtoolsScript\(state\.config\.openChatShortcut\)/)
})
