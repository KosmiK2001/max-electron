'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')
const { chatPopoutScript, x11WindowRoleArgs, setChatPopoutRole, chatPopoutDecorationReady, applyChatPopoutRoleWithRetries, readX11EnvironmentFromSession, x11DisplayEnvironment, readX11EnvironmentFromProcess, handlePopoutFullscreenKey } = require('../app/features')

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

test('chat-only pop-out uses a dedicated X11 role and accepts Electron 44 native handles', () => {
  const nativeHandle = Buffer.from([0x23, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
  const electron44Handle = Buffer.from([0x25, 0x00, 0x00, 0x00])
  const expected = ['xprop', '-id', '0x123', '-f', 'WM_WINDOW_ROLE', '8s', '-set', 'WM_WINDOW_ROLE', 'max-chat-popout']
  const expectedElectron44 = ['xprop', '-id', '0x25', '-f', 'WM_WINDOW_ROLE', '8s', '-set', 'WM_WINDOW_ROLE', 'max-chat-popout']
  assert.deepEqual(x11WindowRoleArgs('linux', nativeHandle), expected)
  assert.deepEqual(x11WindowRoleArgs('linux', electron44Handle), expectedElectron44)
  assert.equal(x11WindowRoleArgs('win32', nativeHandle), null)
  assert.equal(x11WindowRoleArgs('linux', Buffer.alloc(3)), null)
  assert.equal(x11WindowRoleArgs('linux', Buffer.alloc(8)), null)
  assert.equal(x11WindowRoleArgs('linux', Buffer.from([0, 0, 0, 0, 1, 0, 0, 0])), null)
  assert.equal(x11WindowRoleArgs('linux', Buffer.from([0x23, 0x01, 0, 0, 1, 0, 0, 0])), null)
  const calls = []
  assert.equal(setChatPopoutRole('linux', electron44Handle, (...args) => calls.push(args)), true)
  assert.deepEqual(calls, [['xprop', expectedElectron44.slice(1)]])
  assert.equal(setChatPopoutRole('win32', nativeHandle, () => assert.fail('must not call on non-Linux')), false)
})

test('F11 toggles fullscreen only on a plain keydown', () => {
  let fullscreen = false
  let prevented = 0
  const win = {
    isDestroyed: () => false,
    isFullScreen: () => fullscreen,
    setFullScreen: value => { fullscreen = value }
  }
  const event = { preventDefault: () => { prevented++ } }
  assert.equal(handlePopoutFullscreenKey(win, event, { type: 'keyDown', key: 'F11' }), true)
  assert.equal(fullscreen, true)
  assert.equal(prevented, 1)
  assert.equal(handlePopoutFullscreenKey(win, event, { type: 'keyDown', key: 'F11' }), true)
  assert.equal(fullscreen, false)
  assert.equal(prevented, 2)
  assert.equal(handlePopoutFullscreenKey(win, event, { type: 'keyDown', key: 'F11', isAutoRepeat: true }), false)
  assert.equal(handlePopoutFullscreenKey(win, event, { type: 'keyDown', key: 'F11', alt: true }), false)
  assert.equal(handlePopoutFullscreenKey(win, event, { type: 'keyUp', key: 'F11' }), false)
  assert.equal(handlePopoutFullscreenKey(win, event, { type: 'keyDown', key: 'Escape' }), false)
  assert.equal(fullscreen, false)
  assert.equal(prevented, 2)
})

test('X11 environment reader walks launcher ancestors without exposing unrelated vars', () => {
  const files = new Map([
    ['/proc/41/environ', Buffer.from('LANG=ru\0TOKEN=secret\0')],
    ['/proc/41/stat', Buffer.from('41 (max-electron) S 27 1 1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n')],
    ['/proc/27/environ', Buffer.from('DISPLAY=:0.0\0XAUTHORITY=/home/example/.Xauthority\0TOKEN=secret\0')]
  ])
  const reader = file => files.get(file)
  const parentEnv = readX11EnvironmentFromProcess(41, reader)
  assert.deepEqual(parentEnv, { DISPLAY: ':0.0', XAUTHORITY: '/home/example/.Xauthority' })
  assert.deepEqual(x11DisplayEnvironment({}, parentEnv), parentEnv)
  assert.deepEqual(x11DisplayEnvironment({ DISPLAY: ':7' }, parentEnv), { DISPLAY: ':7', XAUTHORITY: '/home/example/.Xauthority' })
  assert.equal(readX11EnvironmentFromProcess(41, () => { throw new Error('missing') }), null)
})

test('main disables the inherited Alt menu on the chat pop-out', () => {
  const main = fs.readFileSync(path.join(__dirname, '../app/main.js'), 'utf8')
  const start = main.indexOf('function openChatWindow')
  const end = main.indexOf('\n// Приём числа непрочитанных', start)
  const implementation = main.slice(start, end)
  assert.match(implementation, /setMenu\(null\)/)
  const setMenu = implementation.indexOf('setMenu(null)')
  const loadChat = implementation.indexOf('chat.loadURL(')
  assert.ok(setMenu >= 0 && setMenu < loadChat)
})

test('F11 toggles pop-out fullscreen and consumes only a plain keydown', () => {
  let fullscreen = false
  let prevented = 0
  const win = {
    isDestroyed: () => false,
    isFullScreen: () => fullscreen,
    setFullScreen: value => { fullscreen = value }
  }
  const event = { preventDefault: () => prevented++ }
  assert.equal(handlePopoutFullscreenKey(win, event, { type: 'keyDown', key: 'F11', isAutoRepeat: false }), true)
  assert.equal(fullscreen, true)
  assert.equal(prevented, 1)
  assert.equal(handlePopoutFullscreenKey(win, event, { type: 'keyDown', key: 'F11', isAutoRepeat: true }), false)
  assert.equal(handlePopoutFullscreenKey(win, event, { type: 'keyDown', key: 'F11', alt: true }), false)
  assert.equal(handlePopoutFullscreenKey(win, event, { type: 'keyUp', key: 'F11' }), false)
  assert.equal(handlePopoutFullscreenKey(win, event, { type: 'keyDown', key: 'Escape' }), false)
  assert.equal(fullscreen, true)
  assert.equal(prevented, 1)
})

test('chat pop-out decoration readiness ignores the main window and parses real quoted xprop role output', () => {
  const readProperty = (xid, property) => ({
    '0x10': { _NET_WM_PID: '12', WM_WINDOW_ROLE: '"browser-window"', _NET_FRAME_EXTENTS: '0, 0, 0, 0' },
    '0x20': { _NET_WM_PID: '12', WM_WINDOW_ROLE: '"max-chat-popout"', _NET_FRAME_EXTENTS: '6, 6, 30, 6' }
  }[xid] || {})[property]
  assert.equal(chatPopoutDecorationReady('0x10', '12', readProperty), false)
  assert.equal(chatPopoutDecorationReady('0x20', '12', readProperty), true)
  assert.equal(chatPopoutDecorationReady('0x20', '99', readProperty), false)
  assert.equal(chatPopoutDecorationReady('0x20', '12', () => null), false)
})

test('main retries chat role until the pop-out receives WM decorations', () => {
  const main = fs.readFileSync(path.join(__dirname, '../app/main.js'), 'utf8')
  const start = main.indexOf('function openChatWindow')
  const end = main.indexOf('\n// Приём числа непрочитанных', start)
  const implementation = main.slice(start, end)
  assert.match(implementation, /chat\.once\('ready-to-show'/)
  assert.match(implementation, /applyChatPopoutRoleWithRetries/)
  assert.match(implementation, /chatPopoutDecorationReady/)
  assert.match(implementation, /delayForAttempt: attempt =>/)
  assert.match(implementation, /chat\.once\('closed'/)
})

test('pop-out role is retried if Electron or the WM overwrites the initial role', () => {
  let role = 'browser-window'
  let runs = 0
  const queued = []
  let cancelled = 0
  let stopped
  stopped = applyChatPopoutRoleWithRetries({
    setRole: () => {
      runs++
      role = 'max-chat-popout'
      if (runs === 1) role = 'browser-window' // late native property overwrite
    },
    isReady: () => role === 'max-chat-popout',
    schedule: (fn, delay) => { queued.push({ fn, delay }); return queued.length },
    cancel: () => { cancelled++ },
    delayForAttempt: attempt => [100, 250, 500][attempt - 1] || 1000
  })
  assert.equal(runs, 1)
  assert.equal(queued.length, 1)
  assert.equal(queued[0].delay, 100)
  queued.shift().fn()
  assert.equal(runs, 2)
  assert.equal(role, 'max-chat-popout')
  assert.equal(queued.length, 0)
  assert.equal(cancelled, 1)
  stopped()
})

test('chat pop-out decoration retries are bounded and cancellable', () => {
  let runs = 0
  const queued = []
  let cancelled = 0
  const stop = applyChatPopoutRoleWithRetries({
    setRole: () => { runs++ },
    isReady: () => false,
    schedule: (fn, delay) => { queued.push({ fn, delay }); return queued.length },
    cancel: () => { cancelled++ },
    delayForAttempt: attempt => [100, 250][attempt - 1] || 500,
    attempts: 3
  })
  assert.equal(runs, 1)
  assert.equal(queued[0].delay, 100)
  queued.shift().fn()
  assert.equal(runs, 2)
  assert.equal(queued[0].delay, 250)
  queued.shift().fn()
  assert.equal(runs, 3)
  assert.equal(queued.length, 0)
  assert.equal(cancelled, 1)
  stop()
})

test('xprop display context can be recovered from the launcher parent', () => {
  const parentEnv = readX11EnvironmentFromProcess(41, procPath => {
    assert.equal(procPath, '/proc/41/environ')
    return Buffer.from('LANG=ru\0DISPLAY=:0.0\0XAUTHORITY=/home/example/.Xauthority\0TOKEN=do-not-read\0')
  })
  assert.deepEqual(parentEnv, { DISPLAY: ':0.0', XAUTHORITY: '/home/example/.Xauthority' })
  assert.deepEqual(x11DisplayEnvironment({}, parentEnv), { DISPLAY: ':0.0', XAUTHORITY: '/home/example/.Xauthority' })
  assert.deepEqual(x11DisplayEnvironment({ DISPLAY: ':7' }, parentEnv), { DISPLAY: ':7', XAUTHORITY: '/home/example/.Xauthority' })
  assert.equal(x11DisplayEnvironment({}, null, null), null)
  const sessionFiles = new Map([
    ['/proc/700/status', Buffer.from('Uid:\t1000\t1000\t1000\t1000\n')],
    ['/proc/700/environ', Buffer.from('DISPLAY=:0.0\0XAUTHORITY=/home/test/.Xauthority\0XDG_SESSION_TYPE=x11\0DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/dbus-test\0')],
    ['/proc/702/status', Buffer.from('Uid:\t1000\t1000\t1000\t1000\n')],
    ['/proc/702/environ', Buffer.from('DISPLAY=:8\0XAUTHORITY=/home/test/.Xauthority\0')]
  ])
  assert.deepEqual(readX11EnvironmentFromSession(file => sessionFiles.get(file), () => ['700', '701', '702'], 1000), {
    DISPLAY: ':0.0', XAUTHORITY: '/home/test/.Xauthority'
  })
})

test('main wires F11 to the fullscreen handler and supplies the X11 environment to xprop', () => {
  const main = fs.readFileSync(path.join(__dirname, '../app/main.js'), 'utf8')
  const start = main.indexOf('function openChatWindow')
  const end = main.indexOf('\n// Приём числа непрочитанных', start)
  const implementation = main.slice(start, end)
  assert.match(main, /const x11Env = x11DisplayEnvironment\(process\.env\)/)
  assert.match(implementation, /chatPopoutDecorationReady/)
  const features = fs.readFileSync(path.join(__dirname, '../app/features.js'), 'utf8')
  assert.match(features, /function readX11EnvironmentFromSession/)
  assert.match(features, /readX11EnvironmentFromSession, x11DisplayEnvironment/)
  assert.match(implementation, /before-input-event/)
  assert.match(implementation, /handlePopoutFullscreenKey\(chat, event, input\)/)
  assert.match(implementation, /\[max-electron\] F11 event:/)
  assert.match(implementation, /\[max-electron\] chat-role attempt:/)
  assert.match(implementation, /env: \{ \.\.\.process\.env, \.\.\.x11Env \}/)
})

test('main disables inherited Alt menu on chat pop-out before load', () => {
  const main = fs.readFileSync(path.join(__dirname, '../app/main.js'), 'utf8')
  const start = main.indexOf('function openChatWindow')
  const end = main.indexOf('\n// Приём числа непрочитанных', start)
  const implementation = main.slice(start, end)
  assert.match(implementation, /setMenu\(null\)/)
  assert.ok(implementation.indexOf('setMenu(null)') < implementation.indexOf('chat.loadURL('))
})

test('main assigns a custom X11 role after displaying the pop-out', () => {
  const main = fs.readFileSync(path.join(__dirname, '../app/main.js'), 'utf8')
  const start = main.indexOf('function openChatWindow')
  const end = main.indexOf('\n// Приём числа непрочитанных', start)
  const implementation = main.slice(start, end)
  assert.match(main, /setChatPopoutRole/)
  assert.match(implementation, /frame: true/)
  assert.match(main, /const \{[^}]*applyChatPopoutRoleWithRetries[^}]*\} = require\('\.\/features'\)/)
  assert.match(implementation, /chatPopoutDecorationReady/)
  assert.match(implementation, /applyChatPopoutRoleWithRetries/)
  const readyHandler = implementation.slice(implementation.indexOf("chat.once('ready-to-show'"))
  const showWindow = readyHandler.indexOf('chat.show()')
  const stopInitialRetry = readyHandler.indexOf('roleStop()')
  assert.ok(showWindow >= 0 && stopInitialRetry > showWindow, 'after showing, wait for the pending role retries to finish')
  const focusWindow = readyHandler.indexOf('chat.focus()')
  const retryStart = readyHandler.indexOf('applyChatPopoutRoleWithRetries')
  assert.ok(showWindow >= 0 && focusWindow > showWindow && retryStart > focusWindow, 'start role retries only after mapping and focusing the pop-out')
  assert.match(implementation, /chat\.once\('closed', \(\) => roleStop\(\)/)
  assert.match(implementation, /!x11Env \|\| chat\.isDestroyed\(\)\) return false/)
  assert.match(implementation, /chat\.once\('ready-to-show'/)
  assert.match(implementation, /chat\.show\(\)[\s\S]*?chat\.focus\(\)[\s\S]*?applyChatPopoutRoleWithRetries/)
  assert.match(implementation, /chat\.once\('closed', \(\) => roleStop\(\)/)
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
