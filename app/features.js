'use strict'

function normalizeTheme (theme) {
  return new Set(['system', 'light', 'dark']).has(theme) ? theme : 'system'
}

function chatUrlFrom (rawUrl) {
  try {
    const url = new URL(rawUrl)
    // Current MAX chats use /<numeric-chat-id>; settings/routes are excluded.
    if (url.origin !== 'https://web.max.ru' || !/^\/-?\d+(?:\/|$)/.test(url.pathname)) return null
    return url.href
  } catch (e) { return null }
}

function themeStorageScript (theme) {
  return `(() => {
    const mode = ${JSON.stringify(normalizeTheme(theme))}
    const key = '__oneme_theme'
    let prefs = {}
    try { prefs = JSON.parse(localStorage.getItem(key) || '{}') } catch (_) {}
    if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) prefs = {}
    if (prefs.colorScheme === mode) return 'unchanged'
    prefs.colorScheme = mode
    localStorage.setItem(key, JSON.stringify(prefs))
    location.reload()
    return 'updated'
  })()`
}

function openChatDevtoolsScript (enabled) {
  const numericChatPath = '^\\/-?\\d+(?:\\/|$)'
  return `(() => {
    const ctl = window.__maxOpenChatShortcut || (window.__maxOpenChatShortcut = { enabled: false, handler: null })
    ctl.enabled = ${JSON.stringify(Boolean(enabled))}
    if (ctl.handler) return 'updated'
    ctl.handler = (event) => {
      if (!ctl.enabled || event.defaultPrevented || event.repeat || !event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return
      if (event.code !== 'KeyW') return
      const target = event.target
      const editing = target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName || '') || (target.closest && target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]')))
      if (editing) return
      let current
      try { current = new URL(location.href) } catch (_) { return }
      if (current.origin !== 'https://web.max.ru' || !new RegExp(${JSON.stringify(numericChatPath)}).test(current.pathname)) return
      if (!window.maxShell || typeof window.maxShell.openChat !== 'function') return
      event.preventDefault()
      event.stopPropagation()
      window.maxShell.openChat(current.href, document.title)
    }
    window.addEventListener('keydown', ctl.handler, true)
    return 'installed'
  })()`
}

function x11WindowRoleArgs (platform, windowHandle) {
  if (platform !== 'linux' || !Buffer.isBuffer(windowHandle) || ![4, 8].includes(windowHandle.length)) return null
  if (windowHandle.length === 8 && windowHandle.subarray(4).some(byte => byte !== 0)) return null
  const windowId = windowHandle.readUInt32LE(0)
  if (windowId === 0) return null
  return ['xprop', '-id', `0x${windowId.toString(16)}`, '-f', 'WM_WINDOW_ROLE', '8s', '-set', 'WM_WINDOW_ROLE', 'max-chat-popout']
}

function setChatPopoutRole (platform, windowHandle, run) {
  const args = x11WindowRoleArgs(platform, windowHandle)
  if (!args || typeof run !== 'function') return false
  run(args[0], args.slice(1))
  return true
}

function chatPopoutDecorationReady (windowId, expectedPid, readProperty) {
  if (typeof windowId !== 'string' || !/^0x[0-9a-f]+$/i.test(windowId) || typeof readProperty !== 'function') return false
  try {
    const pid = String(readProperty(windowId, '_NET_WM_PID') || '').trim()
    const role = String(readProperty(windowId, 'WM_WINDOW_ROLE') || '').trim().replace(/^"|"$/g, '')
    const extents = String(readProperty(windowId, '_NET_FRAME_EXTENTS') || '').match(/\d+/g)
    return pid === String(expectedPid) && role === 'max-chat-popout' && Boolean(extents && extents.some(value => Number(value) > 0))
  } catch (_) {
    return false
  }
}

function applyChatPopoutRoleWithRetries ({ setRole, isReady, schedule = setTimeout, cancel = clearTimeout, delayForAttempt = attempt => Math.min(1000, attempt <= 1 ? 100 : 250 * 2 ** (attempt - 2)), attempts = 8 }) {
  if (typeof setRole !== 'function' || typeof isReady !== 'function' || typeof schedule !== 'function' || typeof cancel !== 'function' || typeof delayForAttempt !== 'function') return () => {}
  let stopped = false
  let timer = null
  let count = 0
  const run = () => {
    if (stopped) return
    count += 1
    try {
      setRole()
      if (isReady()) {
        stop()
        return
      }
    } catch (_) {}
    if (count >= attempts) {
      stop()
      return
    }
    timer = schedule(run, delayForAttempt(count))
  }
  const stop = () => {
    if (stopped) return
    stopped = true
    if (timer !== null) cancel(timer)
  }
  run()
  return stop
}

function readX11EnvironmentFromProcess (pid, readFile = path => require('fs').readFileSync(path)) {
  const seen = new Set()
  let current = pid
  for (let depth = 0; Number.isInteger(current) && current > 1 && depth < 24 && !seen.has(current); depth++) {
    seen.add(current)
    try {
      const env = readFile(`/proc/${current}/environ`)
      const text = Buffer.isBuffer(env) ? env.toString() : String(env)
      const vars = {}
      for (const item of text.split('\0')) {
        const eq = item.indexOf('=')
        if (eq < 0) continue
        const key = item.slice(0, eq)
        if (key === 'DISPLAY' || key === 'XAUTHORITY') vars[key] = item.slice(eq + 1)
      }
      if (vars.DISPLAY) return vars
    } catch (_) {}
    try {
      const stat = readFile(`/proc/${current}/stat`).toString()
      const end = stat.lastIndexOf(')')
      current = Number(stat.slice(end + 2).split(' ')[1])
    } catch (_) { return null }
  }
  return null
}

function readX11EnvironmentFromSession (readFile = file => require('fs').readFileSync(file), listProcesses = () => require('fs').readdirSync('/proc'), uid = typeof process.getuid === 'function' ? process.getuid() : null) {
  if (!Number.isInteger(uid)) return null
  const candidates = new Map()
  let pids
  try { pids = listProcesses().filter(value => /^\d+$/.test(String(value))).map(Number) } catch (_) { return null }
  for (const pid of pids) {
    try {
      const status = readFile(`/proc/${pid}/status`).toString()
      const uidLine = status.split('\n').find(line => line.startsWith('Uid:'))
      if (!uidLine || Number(uidLine.trim().split(/\s+/)[2]) !== uid) continue
      const raw = readFile(`/proc/${pid}/environ`)
      const vars = {}
      for (const item of (Buffer.isBuffer(raw) ? raw.toString() : String(raw)).split('\0')) {
        const eq = item.indexOf('=')
        if (eq > 0) vars[item.slice(0, eq)] = item.slice(eq + 1)
      }
      if (!vars.DISPLAY || !vars.XAUTHORITY) continue
      const key = JSON.stringify([vars.DISPLAY, vars.XAUTHORITY])
      const weight = 1 + (vars.XDG_SESSION_TYPE === 'x11' ? 8 : 0) + (vars.DBUS_SESSION_BUS_ADDRESS && vars.DBUS_SESSION_BUS_ADDRESS.startsWith('unix:path=/tmp/dbus-') ? 4 : 0)
      const candidate = candidates.get(key) || { DISPLAY: vars.DISPLAY, XAUTHORITY: vars.XAUTHORITY, weight: 0 }
      candidate.weight += weight
      candidates.set(key, candidate)
    } catch (_) {}
  }
  const ranked = [...candidates.values()].sort((a, b) => b.weight - a.weight)
  if (!ranked.length || (ranked.length > 1 && ranked[0].weight === ranked[1].weight)) return null
  return { DISPLAY: ranked[0].DISPLAY, XAUTHORITY: ranked[0].XAUTHORITY }
}

function x11DisplayEnvironment (env = process.env, parentEnv = readX11EnvironmentFromProcess(process.ppid), sessionEnv) {
  const result = {}
  if (env && typeof env.DISPLAY === 'string' && env.DISPLAY.trim()) result.DISPLAY = env.DISPLAY
  if (env && typeof env.XAUTHORITY === 'string' && env.XAUTHORITY.trim()) result.XAUTHORITY = env.XAUTHORITY
  if (env && typeof env.MAX_ELECTRON_DISPLAY === 'string' && env.MAX_ELECTRON_DISPLAY.trim()) result.DISPLAY = env.MAX_ELECTRON_DISPLAY
  if (env && typeof env.MAX_ELECTRON_XAUTHORITY === 'string' && env.MAX_ELECTRON_XAUTHORITY.trim()) result.XAUTHORITY = env.MAX_ELECTRON_XAUTHORITY
  if (parentEnv) {
    if (!result.DISPLAY && typeof parentEnv.DISPLAY === 'string' && parentEnv.DISPLAY.trim()) result.DISPLAY = parentEnv.DISPLAY
    if (!result.XAUTHORITY && typeof parentEnv.XAUTHORITY === 'string' && parentEnv.XAUTHORITY.trim()) result.XAUTHORITY = parentEnv.XAUTHORITY
  }
  const desktopEnv = sessionEnv === undefined ? readX11EnvironmentFromSession() : sessionEnv
  if (!result.DISPLAY && desktopEnv) {
    if (typeof desktopEnv.DISPLAY === 'string' && desktopEnv.DISPLAY.trim()) result.DISPLAY = desktopEnv.DISPLAY
    if (!result.XAUTHORITY && typeof desktopEnv.XAUTHORITY === 'string' && desktopEnv.XAUTHORITY.trim()) result.XAUTHORITY = desktopEnv.XAUTHORITY
  }
  return result.DISPLAY ? result : null
}

function handlePopoutFullscreenKey (win, event, input) {
  if (!win || win.isDestroyed() || !input || input.type !== 'keyDown' || input.key !== 'F11' || input.alt || input.control || input.meta || input.isAutoRepeat) return false
  event.preventDefault()
  win.setFullScreen(!win.isFullScreen())
  return true
}

function chatPopoutScript (theme) {
  const css = `
    #app {
      max-width: none !important;
      width: 100% !important;
      margin: 0 !important;
    }
    #app > .container {
      height: 100% !important;
      min-height: 0 !important;
    }
    #app > .container > .app {
      grid-template-areas: "main" !important;
      grid-template-columns: minmax(0, 1fr) !important;
      grid-template-rows: minmax(0, 1fr) !important;
      height: 100% !important;
      min-height: 0 !important;
    }
    #app > .container > .app > .navigation,
    #app > .container > .app > .aside,
    #app > .container > .app > .collapsedCall,
    #app > .container > .app > .player,
    #app > .container > .app > .tabbar {
      display: none !important;
    }
    #app > .container > .app > .main {
      display: block !important;
      grid-area: main !important;
      min-width: 0 !important;
      width: 100% !important;
      max-width: none !important;
    }
    html, body, #app {
      height: 100% !important;
      min-height: 0 !important;
    }
  `
  return `(() => {
    const id = 'max-electron-chat-popout-style'
    if (location.origin !== 'https://web.max.ru') return 'untrusted-origin'
    let style = document.getElementById(id)
    if (!style) {
      style = document.createElement('style')
      style.id = id
      document.head.appendChild(style)
    }
    style.textContent = ${JSON.stringify(css)}
    const mode = ${JSON.stringify(normalizeTheme(theme))}
    const key = '__oneme_theme'
    let prefs = {}
    try { prefs = JSON.parse(localStorage.getItem(key) || '{}') } catch (_) {}
    if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) prefs = {}
    if (prefs.colorScheme !== mode) {
      prefs.colorScheme = mode
      localStorage.setItem(key, JSON.stringify(prefs))
      location.reload()
      return 'theme-updated'
    }
    return 'installed'
  })()`
}

module.exports = { normalizeTheme, chatUrlFrom, themeStorageScript, openChatDevtoolsScript, x11WindowRoleArgs, setChatPopoutRole, chatPopoutDecorationReady, applyChatPopoutRoleWithRetries, readX11EnvironmentFromSession, x11DisplayEnvironment, readX11EnvironmentFromProcess, handlePopoutFullscreenKey, chatPopoutScript }
