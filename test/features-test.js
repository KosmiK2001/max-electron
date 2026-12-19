'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const { normalizeTheme, chatUrlFrom, themeStorageScript, openChatDevtoolsScript } = require('../app/features')

test('theme setting accepts system, light, dark and defaults invalid values to system', () => {
  assert.equal(normalizeTheme('system'), 'system')
  assert.equal(normalizeTheme('light'), 'light')
  assert.equal(normalizeTheme('dark'), 'dark')
  assert.equal(normalizeTheme('sepia'), 'system')
  assert.equal(normalizeTheme(undefined), 'system')
})

test('chat URL validator accepts only numbered HTTPS web.max.ru routes', () => {
  const chatUrl = 'https://web.max.ru/-12345?foo=1#message-9'
  assert.equal(chatUrlFrom(chatUrl), chatUrl)
  assert.equal(chatUrlFrom('https://web.max.ru/0'), 'https://web.max.ru/0')
  for (const invalid of ['https://web.max.ru/', 'https://web.max.ru/settings', 'https://evil.example/-123', 'http://web.max.ru/-123']) {
    assert.equal(chatUrlFrom(invalid), null)
  }
})

test('generated shortcut script is valid JavaScript and handles Alt+W', () => {
  const source = openChatDevtoolsScript(true)
  assert.doesNotThrow(() => new Function(`return ${source}`))
  const listeners = {}
  const opened = []
  const context = {
    window: { addEventListener: (name, fn, capture) => { listeners[name] = { fn, capture } }, maxShell: { openChat: (...args) => opened.push(args) } },
    location: { href: 'https://web.max.ru/-4?x=1' },
    document: { title: 'Alice chat' },
    URL
  }
  assert.equal(vm.runInNewContext(source, context), 'installed')
  assert.equal(listeners.keydown.capture, true)
  let prevented = false
  let stopped = false
  listeners.keydown.fn({
    code: 'KeyW', altKey: true, ctrlKey: false, shiftKey: false, metaKey: false, repeat: false,
    target: { tagName: 'BODY' },
    preventDefault () { prevented = true },
    stopPropagation () { stopped = true }
  })
  assert.deepEqual(opened, [['https://web.max.ru/-4?x=1', 'Alice chat']])
  assert.equal(prevented, true)
  assert.equal(stopped, true)
})

test('main restores selected theme after navigation reloads', () => {
  const main = fs.readFileSync(path.join(__dirname, '../app/main.js'), 'utf8')
  const start = main.indexOf("state.win.webContents.on('did-finish-load', () => {")
  assert.notEqual(start, -1)
  const end = main.indexOf('\n  })', start)
  assert.notEqual(end, -1)
  const listener = main.slice(start, end)
  assert.match(listener, /themeStorageScript\(state\.config\.theme\)/)
  assert.match(listener, /isTrusted\(state\.win\.webContents\.getURL\(\)\)/)
})
test('main injects the generated handler on document load', () => {
  const main = fs.readFileSync(path.join(__dirname, '../app/main.js'), 'utf8')
  const begin = main.indexOf('function injectTitlebar')
  const end = main.indexOf('function injectNotifDedupe', begin)
  assert.ok(begin >= 0 && end > begin)
  assert.match(main.slice(begin, end), /openChatDevtoolsScript\(state\.config\.openChatShortcut\)/)
})


test('theme script modifies only colorScheme and reloads once', () => {
  const store = new Map([['__oneme_theme', JSON.stringify({ colorScheme: 'system', colorTheme: 'space', fontScale: 'large' })]])
  let writes = 0
  let reloads = 0
  const context = {
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { writes++; store.set(k, v) } },
    location: { reload: () => { reloads++ } }
  }
  assert.equal(vm.runInNewContext(themeStorageScript('dark'), context), 'updated')
  assert.deepEqual(JSON.parse(store.get('__oneme_theme')), { colorScheme: 'dark', colorTheme: 'space', fontScale: 'large' })
  assert.equal(writes, 1)
  assert.equal(reloads, 1)
})

test('theme script does nothing when scheme is already selected', () => {
  const store = new Map([['__oneme_theme', JSON.stringify({ colorScheme: 'light', colorTheme: 'space' })]])
  let writes = 0
  let reloads = 0
  const context = {
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { writes++; store.set(k, v) } },
    location: { reload: () => { reloads++ } }
  }
  assert.equal(vm.runInNewContext(themeStorageScript('light'), context), 'unchanged')
  assert.equal(writes, 0)
  assert.equal(reloads, 0)
})
