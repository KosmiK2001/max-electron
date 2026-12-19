'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')
const { chatPopoutScript, x11WindowRoleArgs, setChatPopoutRole } = require('../app/features')

test('chat popout hides MAX navigation, list and unused grid regions', () => {
  const script = chatPopoutScript('system')
  assert.doesNotThrow(() => new Function(`return ${script}`))
  const head = { children: [], appendChild (node) { this.children.push(node); node.parentElement = this } }
  const document = {
    head,
    createElement (tagName) { return { tagName, id: '', textContent: '' } },
    getElementById (id) { return head.children.find(node => node.id === id) || null }
  }
  const context = {
    document,
    location: { origin: 'https://web.max.ru' },
    localStorage: { getItem: () => '{"colorScheme":"system"}', setItem () {} }
  }
  assert.equal(vm.runInNewContext(script, context), 'installed')
  const css = head.children[0].textContent
  for (const selector of ['.navigation', '.aside', '.collapsedCall', '.player', '.tabbar']) {
    assert.ok(css.includes(selector), `chat-only mode must hide ${selector}`)
  }
  assert.match(css, /display: none !important/)
  assert.match(css, /grid-template-columns: minmax\(0, 1fr\) !important/)
  assert.match(css, /grid-template-rows: minmax\(0, 1fr\) !important/)
  assert.match(css, /grid-area: main !important/)
  assert.match(css, /grid-template-areas: "main" !important/)
})

test('chat popout installer is idempotent, preserves MAX theme fields, and refuses other origins', () => {
  const script = chatPopoutScript('dark')
  const head = {
    children: [],
    appendChild (node) { this.children.push(node); node.parentElement = this }
  }
  const document = {
    head,
    createElement (tagName) { return { tagName, id: '', textContent: '' } },
    getElementById (id) { return head.children.find(node => node.id === id) || null }
  }
  const store = new Map([['__oneme_theme', JSON.stringify({ colorScheme: 'dark', colorTheme: 'ocean', fontScale: 1.15 })]])
  const context = {
    document,
    location: { origin: 'https://web.max.ru', reloads: 0, reload () { this.reloads++ } },
    localStorage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) }
  }
  assert.equal(vm.runInNewContext(script, context), 'installed')
  assert.equal(head.children.length, 1)
  assert.deepEqual(JSON.parse(store.get('__oneme_theme')), { colorScheme: 'dark', colorTheme: 'ocean', fontScale: 1.15 })
  assert.equal(context.location.reloads, 0)
  assert.equal(vm.runInNewContext(script, context), 'installed')
  assert.equal(head.children.length, 1)
  const foreign = { ...context, location: { origin: 'https://evil.example' } }
  assert.equal(vm.runInNewContext(script, foreign), 'untrusted-origin')
  assert.equal(head.children.length, 1)
})

test('chat-only pop-out uses a dedicated X11 role and rejects invalid handles', () => {
  const nativeHandle = Buffer.from([0x23, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
  const expected = ['xprop', '-id', '0x123', '-f', 'WM_WINDOW_ROLE', '8s', '-set', 'WM_WINDOW_ROLE', 'max-chat-popout']
  assert.deepEqual(x11WindowRoleArgs('linux', nativeHandle), expected)
  assert.equal(x11WindowRoleArgs('win32', nativeHandle), null)
  assert.equal(x11WindowRoleArgs('linux', Buffer.alloc(3)), null)
  assert.equal(x11WindowRoleArgs('linux', Buffer.alloc(8)), null)
  assert.equal(x11WindowRoleArgs('linux', Buffer.from([0, 0, 0, 0, 0, 0, 1, 0x23])), null)
  assert.equal(x11WindowRoleArgs('linux', Buffer.from([0x23, 0x01, 0, 0, 1, 0, 0, 0])), null)
  const calls = []
  assert.equal(setChatPopoutRole('linux', nativeHandle, (...args) => calls.push(args)), true)
  assert.deepEqual(calls, [['xprop', expected.slice(1)]])
  assert.equal(setChatPopoutRole('win32', nativeHandle, () => assert.fail('must not call on non-Linux')), false)
})

test('main disables the inherited Alt menu on the chat pop-out', () => {
  const main = fs.readFileSync(path.join(__dirname, '../app/main.js'), 'utf8')
  const start = main.indexOf('function openChatWindow')
  const end = main.indexOf('\n// Приём числа непрочитанных', start)
  const implementation = main.slice(start, end)
  const setMenuNull = implementation.indexOf('chat.setMenu(null)')
  const loadChat = implementation.indexOf('chat.loadURL(')
  assert.ok(setMenuNull >= 0 && setMenuNull < loadChat, 'remove the inherited Alt-triggered menu before loading the pop-out')
})

test('main assigns a custom X11 role after displaying the pop-out', () => {
  const main = fs.readFileSync(path.join(__dirname, '../app/main.js'), 'utf8')
  const start = main.indexOf('function openChatWindow')
  const end = main.indexOf('\n// Приём числа непрочитанных', start)
  const implementation = main.slice(start, end)
  assert.match(main, /setChatPopoutRole/)
  assert.match(implementation, /frame: true/)
  const readyHandler = implementation.slice(implementation.indexOf("chat.once('ready-to-show'"))
  const showWindow = readyHandler.indexOf('chat.show()')
  const roleUpdate = readyHandler.indexOf('setChatWindowRole()')
  assert.ok(showWindow >= 0 && roleUpdate > showWindow, 'set WM role after displaying the pop-out')
  const focusWindow = readyHandler.indexOf('chat.focus()')
  const deferRoleUpdate = readyHandler.indexOf('setImmediate(() =>')
  const roleSetup = readyHandler.indexOf('setChatWindowRole()', deferRoleUpdate)
  assert.ok(showWindow >= 0 && focusWindow > showWindow && deferRoleUpdate > focusWindow && roleSetup > deferRoleUpdate, 'map and focus the pop-out before updating its WM role')
  assert.match(readyHandler, /if \(chat\.isDestroyed\(\)\) return/)
  assert.match(readyHandler, /try \{[\s\S]*?setChatWindowRole\(\)[\s\S]*?catch \(e\)[\s\S]*?console\.error/)
  assert.match(implementation, /chat\.once\('ready-to-show'/)
  assert.match(implementation, /executeJavaScript\(chatPopoutScript\(state\.config\.theme\), false\)/)
})

test('main opens a decorated standalone BrowserWindow and installs chat-only CSS on load', () => {
  const main = fs.readFileSync(path.join(__dirname, '../app/main.js'), 'utf8')
  assert.match(main, /chatPopoutScript/)
  const start = main.indexOf('function openChatWindow')
  const end = main.indexOf('\n// Приём числа непрочитанных', start)
  assert.notEqual(start, -1)
  assert.notEqual(end, -1)
  const implementation = main.slice(start, end)
  assert.match(implementation, /frame: true/)
  assert.match(implementation, /autoHideMenuBar: true/)
  assert.match(implementation, /const installChatView = \(\) =>/)
  assert.match(implementation, /chat\.webContents\.on\('dom-ready', installChatView\)/)
  assert.match(implementation, /chat\.webContents\.on\('did-finish-load', installChatView\)/)
  assert.match(implementation, /executeJavaScript\(chatPopoutScript\(state\.config\.theme\), false\)/)
})
