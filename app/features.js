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

module.exports = { normalizeTheme, chatUrlFrom, themeStorageScript, openChatDevtoolsScript }
