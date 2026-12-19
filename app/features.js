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
  if (platform !== 'linux' || !Buffer.isBuffer(windowHandle) || windowHandle.length !== 8) return null
  if (windowHandle.subarray(4).some(byte => byte !== 0)) return null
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

module.exports = { normalizeTheme, chatUrlFrom, themeStorageScript, openChatDevtoolsScript, x11WindowRoleArgs, setChatPopoutRole, chatPopoutScript }
