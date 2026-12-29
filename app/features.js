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

// ---------------------------------------------------------------------------
// Локальный фильтр отправителей.
//
// Задача: убрать из чата назойливого бота, НЕ трогая аккаунт на сервере и не
// заводя никаких списков ID. MAX не отдаёт идентификатор отправителя в DOM,
// поэтому ключ строится из того, что видно в конкретном сообщении: нормализованное
// отображаемое имя + путь аватара (query-параметры аватара меняются на каждом
// запросе и отбрасываются). Ключ — 64-битный FNV-1a, 16 hex-символов.
//
// Всё живёт в localStorage страницы web.max.ru и снимается кнопкой «Показать»
// или полной очисткой списка — фильтр обратим и локален.
// ---------------------------------------------------------------------------
const FNV_OFFSET_BASIS = 0xcbf29ce484222325n
const FNV_PRIME = 0x100000001b3n

function stableSenderHash (value) {
  let hash = FNV_OFFSET_BASIS
  for (const byte of Buffer.from(String(value), 'utf8')) {
    hash ^= BigInt(byte)
    hash = BigInt.asUintN(64, hash * FNV_PRIME)
  }
  return hash.toString(16).padStart(16, '0')
}

function normalizeSenderName (value) {
  return String(value || '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase()
}

function senderAvatarPath (value) {
  const text = String(value || '').trim()
  if (!text) return ''
  try {
    return new URL(text, 'https://web.max.ru/').pathname
  } catch (_) {
    return text.split('?')[0].split('#')[0]
  }
}

function senderFilterKey (name, avatar) {
  const normalized = normalizeSenderName(name)
  if (!normalized) return null
  return stableSenderHash(normalized + '\u0000' + senderAvatarPath(avatar))
}

function normalizeHiddenSenders (value) {
  if (!Array.isArray(value)) return []
  const out = []
  const seen = new Set()
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const key = String(item.key || '')
    if (!/^[0-9a-f]{16}$/.test(key) || seen.has(key)) continue
    const label = String(item.label || '').replace(/\s+/g, ' ').trim().slice(0, 100)
    if (!label) continue
    seen.add(key)
    out.push({ key, label })
    if (out.length >= 200) break
  }
  return out
}

function senderFilterScript (hiddenSenders, enabled = true) {
  const serialized = JSON.stringify(normalizeHiddenSenders(hiddenSenders))
  const initial = enabled === true
  return `(() => {
    if (location.origin !== 'https://web.max.ru') return 'untrusted-origin'
    if (!document.body) return 'no-body'
    const STORAGE_KEY = '__max_electron_hidden_senders_v1'
    const STYLE_ID = 'max-electron-sender-filter-style'
    const HIDDEN = 'max-electron-hidden-sender'
    const BUTTON = 'max-electron-hide-sender'
    const previous = window.__maxSenderFilter
    if (previous && typeof previous.sync === 'function') {
      previous.sync(${initial}, ${serialized})
      return 'updated'
    }
    let enabled = ${initial}
    const normalizeName = (value) => String(value || '').normalize('NFKC').replace(/\\s+/g, ' ').trim().toLocaleLowerCase()
    const avatarPath = (value) => {
      const text = String(value || '').trim()
      if (!text) return ''
      try { return new URL(text, location.href).pathname } catch (_) { return text.split('?')[0].split('#')[0] }
    }
    const hash = (value) => {
      let h = 0xcbf29ce484222325n
      for (const byte of new TextEncoder().encode(value)) { h ^= BigInt(byte); h = BigInt.asUintN(64, h * 0x100000001b3n) }
      return h.toString(16).padStart(16, '0')
    }
    const keyOf = (name, avatar) => {
      const normalized = normalizeName(name)
      const path = avatarPath(avatar)
      // MAX не отдаёт senderId в DOM: личность — имя и/или аватар. В групповых
      // блоках имя есть только у первого сообщения, аватар — тоже, поэтому
      // ключ допускается и без имени; наследование по блоку делает apply().
      if (!normalized && !path) return null
      return hash(normalized + '\u0000' + path)
    }
    const read = () => {
      try {
        const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
        return Array.isArray(value) ? value : []
      } catch (_) { return [] }
    }
    const write = () => {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(hidden.values()))) } catch (_) {}
    }
    // Состояние «фильтр включён» тоже в localStorage: его читает обёртка
    // уведомлений (notif-dedupe.js) в чужом мире/до установки фильтра.
    const ENABLED_KEY = '__max_electron_sender_filter_on_v1'
    const writeEnabled = () => {
      try { localStorage.setItem(ENABLED_KEY, enabled ? '1' : '0') } catch (_) {}
    }
    const hidden = new Map(${serialized}.map((item) => [item.key, item]))
    for (const item of read()) {
      if (!item || !/^[0-9a-f]{16}$/.test(String(item.key || '')) || !item.label) continue
      if (!hidden.has(item.key)) hidden.set(item.key, { key: item.key, label: String(item.label).slice(0, 100) })
    }
    writeEnabled()
    // Скрытый отправитель в системном уведомлении. MAX формирует уведомление
    // так: title = имя чата (в личке — имя собеседника), body = «Короткое имя:
    // текст» в группах (в личке — просто текст), icon = аватар отправителя
    // (в личке) или чата. Ключ фильтра = hash(имя \\0 путь аватара), поэтому
    // сверяем и ключ (если путь аватара совпал), и имя (метку скрытого
    // отправителя): в группах иконка уведомления — аватар чата, а не
    // отправителя, так что имя в body — единственный общий признак.
    const SILENT_SUFFIX = /\\s*\\u{1F515}\\s*$/u
    const notificationNames = (title, body) => {
      const names = new Set()
      const add = (value) => {
        const name = normalizeName(String(value || '').replace(SILENT_SUFFIX, ''))
        if (name) names.add(name)
      }
      add(title)
      const match = /^(.{1,80}?):\\s/.exec(String(body || ''))
      if (match) add(match[1])
      return names
    }
    const isHiddenNotification = (title, body, icon) => {
      if (!enabled || !hidden.size) return false
      const names = notificationNames(title, body)
      if (!names.size) return false
      const path = avatarPath(icon)
      let labels = null
      for (const name of names) {
        if (labels === null) labels = senderNameVariants()
        if (labels.has(name)) return true
        if (path && hidden.has(hash(name + '\\u0000' + path))) return true
      }
      return false
    }
    const blocks = () => Array.from(document.querySelectorAll('.messageWrapper:not(.messageWrapper--control):not(.messageWrapper--widget)'))
    const tidy = (value) => String(value || '').replace(/\\s+/g, ' ').trim()
    // MAX показывает отправителя то полным именем (заголовок сообщения,
    // заголовок лички), то коротким «Имя Ф.» (список чатов, body уведомления).
    // Метка в списке скрытых — из заголовка сообщения (полное имя), поэтому
    // для сравнения держим обе формы.
    const labelNameVariants = (label) => {
      const out = new Set()
      const full = normalizeName(label)
      if (full) out.add(full)
      const parts = tidy(label).split(' ')
      if (parts.length >= 2) {
        const rest = parts.slice(1).join(' ')
        out.add(normalizeName(parts[0] + ' ' + rest[0] + '.'))
        out.add(normalizeName(parts[0] + ' ' + rest[0]))
      }
      return out
    }
    const senderNameVariants = () => {
      const out = new Set()
      for (const item of hidden.values()) {
        for (const variant of labelNameVariants(item.label)) out.add(variant)
      }
      return out
    }
    // Разметка MAX минифицирована, классы заголовка меняются между сборками,
    // поэтому имя ищем по нескольким кандидатам, а не по одному селектору.
    const NAME_SELECTORS = [
      '[data-author-color]',
      '[class*="authorName" i]',
      '[class*="author-name" i]',
      '[class*="senderName" i]',
      '[class*="messageAuthor" i]',
      '[class*="bubbleName" i]',
      '[class*="author" i]'
    ]
    const authorName = (block) => {
      const marked = block.getAttribute('max-electron-author')
      if (marked) return tidy(marked)
      for (const selector of NAME_SELECTORS) {
        const node = block.querySelector(selector)
        const text = node ? tidy(node.textContent) : ''
        if (text && text.length <= 100) return text
      }
      for (const node of block.querySelectorAll('[aria-label], [title], img[alt]')) {
        const value = tidy(node.getAttribute('aria-label') || node.getAttribute('title') || node.getAttribute('alt'))
        if (value && value.length <= 100) return value
      }
      return ''
    }
    // Аватар отправителя: единственный стабильный признак, который есть у
    // каждого входящего сообщения. Картинки вложений (max2-*.vkuser.net,
    // okcdn.ru) сюда не попадают — фильтр по имени файла/хосту аватара.
    const authorAvatar = (block) => {
      for (const image of block.querySelectorAll('img')) {
        const src = image.currentSrc || image.src || ''
        if (!src || src.startsWith('data:') || src.startsWith('blob:')) continue
        if (/avatar/i.test(src) || /i\.oneme\.ru/.test(src)) return src
      }
      return ''
    }
    const apply = () => {
      let inherited = null
      for (const block of blocks()) {
        if (block.classList.contains('messageWrapper--isOut')) inherited = null
        const name = authorName(block)
        const key = name ? keyOf(name, authorAvatar(block)) : inherited
        block.classList.toggle(HIDDEN, !!(enabled && key && hidden.has(key)))
        if (name) inherited = key
      }
      applyChatList()
    }
    // --- Список чатов слева ---
    // Ячейка чата: .cell внутри списка .scrollListScrollable. Заголовок —
    // .title (h3), последняя переписка — .text: в группах это «Иван П.: текст»
    // (автор коротким именем и двоеточие), в личке/канале просто текст.
    // Прячем .text (visibility, чтобы не прыгала вёрстка), если последнее
    // сообщение от скрытого отправителя (по имени в префиксе) или сам чат
    // назван его именем (личка, канал).
    // Ячейки списка чатов — .cell (в списке .scrollListScrollable, а также в
    // результатах поиска). Берём все .cell в документе: если по какой-то
    // причине контейнер другой, превью всё равно найдётся.
    const CHAT_CELL_SELECTOR = '.cell'
    const HIDDEN_PREVIEW = 'max-electron-hidden-sender-preview'
    // В ячейке два .text: внутри h3.title (span.name > span.text — имя чата) и
    // собственно превью (span.text — прямой ребёнок кнопки .cell). Берём
    // именно прямой дочерний .text, а если разметка изменится — первый .text
    // вне заголовка.
    const chatPreviewNode = (cell) => {
      const children = Array.prototype.slice.call(cell.children || [])
      const direct = children.find((child) => child.classList && child.classList.contains('text'))
      if (direct) return direct
      const candidates = Array.prototype.slice.call(cell.querySelectorAll('.text'))
      for (const node of candidates) {
        if (typeof node.closest === 'function' && node.closest('.title, h3')) continue
        return node
      }
      return candidates[0] || null
    }
    const PREVIEW_FALLBACK = 'max-electron-sender-preview-fallback'
    const previewCache = new Map()
    // Последнее видимое (не скрытое фильтром) сообщение открытого чата:
    // им заменяем пустое превью в списке, когда последнее сообщение скрыто.
    // В групповом пузыре имя автора рисуется внутри .message (span.author),
    // поэтому .textContent начинается с имени. Снимаем элемент автора (по
    // клону) и, на всякий случай, отрезаем префикс-имя из строки.
    const stripAuthorPrefix = (text, author) => {
      const normAuthor = normalizeName(author).replace(/\\s+/g, '')
      if (!normAuthor) return text
      let acc = ''
      let i = 0
      for (; i < text.length && acc.length < normAuthor.length; i++) {
        const ch = text[i]
        if (/\\s/.test(ch)) continue
        acc += ch.toLocaleLowerCase()
      }
      if (acc !== normAuthor) return text
      return text.slice(i).replace(/^[\\s:.,;•·—-]+/u, '')
    }
    const messageTextOf = (block) => {
      const content = block.querySelector('.message') || block
      let raw = content
      try {
        if (typeof content.cloneNode === 'function') {
          const copy = content.cloneNode(true)
          let authorNodes = []
          try { authorNodes = Array.from(copy.querySelectorAll('[class*="author" i]')) } catch (_) {}
          for (const node of authorNodes) {
            if (node.parentNode && typeof node.parentNode.removeChild === 'function') node.parentNode.removeChild(node)
          }
          raw = copy
        }
      } catch (_) { raw = content }
      return tidy(raw.textContent)
    }
    const visibleChatSnippet = () => {
      let scroller = null
      try {
        for (const node of Array.from(document.querySelectorAll('[class*="ScrollListScrollable"]'))) {
          if (node.querySelector && node.querySelector('.messageWrapper')) { scroller = node; break }
        }
      } catch (_) {}
      if (!scroller) return ''
      const list = Array.from(scroller.querySelectorAll('.messageWrapper:not(.messageWrapper--control):not(.messageWrapper--widget)'))
      for (let i = list.length - 1; i >= 0; i--) {
        const block = list[i]
        if (block.classList.contains(HIDDEN)) continue
        const own = block.classList.contains('messageWrapper--isOut')
        const author = own ? '' : authorName(block)
        let text = messageTextOf(block)
        if (!text) continue
        if (author) text = stripAuthorPrefix(text, author)
        if (!text) continue
        if (text.length > 300) text = text.slice(0, 300)
        const label = own ? 'Вы' : author
        return label ? label + ': ' + text : text
      }
      return ''
    }
    const applyChatList = () => {
      let cells = []
      try { cells = Array.from(document.querySelectorAll(CHAT_CELL_SELECTOR)) } catch (_) { cells = [] }
      if (!cells.length) return
      const names = enabled && hidden.size ? senderNameVariants() : null
      for (const cell of cells) {
        const previewNode = chatPreviewNode(cell)
        let hide = false
        let titleText = ''
        if (names) {
          const titleNode = cell.querySelector('.title') || cell.querySelector('h3')
          titleText = titleNode ? tidy(titleNode.textContent) : ''
          const title = normalizeName(titleText)
          const preview = previewNode ? tidy(previewNode.textContent).replace(SILENT_SUFFIX, '') : ''
          if (title && names.has(title)) hide = true
          else {
            const colon = preview.indexOf(':')
            if (colon > 0 && colon <= 80) {
              const prefix = normalizeName(preview.slice(0, colon))
              if (prefix && names.has(prefix)) hide = true
            }
          }
        }
        if (!previewNode || !previewNode.classList) continue
        previewNode.classList.toggle(HIDDEN_PREVIEW, hide)
        const existing = typeof previewNode.querySelector === 'function' ? previewNode.querySelector('.' + PREVIEW_FALLBACK) : null
        let fallbackText = ''
        if (hide) {
          if (cell.classList.contains('cell--selected')) {
            fallbackText = visibleChatSnippet()
            if (fallbackText && titleText) previewCache.set(titleText, fallbackText)
          } else if (titleText && previewCache.has(titleText)) {
            fallbackText = previewCache.get(titleText)
          }
        }
        if (fallbackText) {
          let node = existing
          if (!node) {
            node = document.createElement('span')
            node.className = PREVIEW_FALLBACK
            node.setAttribute('aria-hidden', 'true')
            previewNode.appendChild(node)
          }
          if (node.textContent !== fallbackText) node.textContent = fallbackText
        } else if (existing && existing.parentNode && typeof existing.parentNode.removeChild === 'function') {
          existing.parentNode.removeChild(existing)
        }
      }
    }
    const sync = (value, entries) => {
      enabled = value === true
      for (const item of entries || []) {
        if (item && /^[0-9a-f]{16}$/.test(item.key || '') && item.label && !hidden.has(item.key)) hidden.set(item.key, item)
      }
      writeEnabled()
      write()
      apply()
      render()
    }
    const hide = (block) => {
      const name = authorName(block)
      const key = keyOf(name, authorAvatar(block))
      if (!key) return false
      hidden.set(key, { key, label: (name || 'Отправитель').slice(0, 100) })
      write()
      apply()
      render()
      return true
    }
    const restore = (key) => {
      hidden.delete(key)
      write()
      apply()
      render()
    }
    const clear = () => {
      hidden.clear()
      write()
      apply()
      render()
    }
    const ensureStyle = () => {
      if (document.getElementById(STYLE_ID)) return
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = [
        '.messageWrapper{position:relative}',
        '.' + HIDDEN + '{display:none !important}',
        '.' + HIDDEN_PREVIEW + '{visibility:hidden !important;position:relative !important}',
        '.' + PREVIEW_FALLBACK + '{visibility:visible !important;position:absolute !important;left:0;top:0;right:0;',
        'max-height:100%;overflow:hidden;display:-webkit-box !important;-webkit-line-clamp:2;-webkit-box-orient:vertical;',
        'white-space:normal;pointer-events:none;color:inherit;font:inherit}',
        '[' + BUTTON + ']{position:absolute;top:2px;right:4px;z-index:5;opacity:0;pointer-events:none;',
        'padding:0 5px;border:0;border-radius:4px;background:rgba(127,127,127,.35);color:inherit;',
        'font:inherit;line-height:16px;cursor:pointer;transition:opacity .12s}',
        '.messageWrapper:hover [' + BUTTON + ']{opacity:1;pointer-events:auto}',
        '#max-shell-actions .max-electron-senders-toggle{all:unset !important;display:inline-flex !important;',
        'align-self:center !important;align-items:center !important;gap:4px !important;padding:0 8px !important;height:22px !important;',
        'margin:0 8px 0 8px !important;border:1px solid rgba(127,127,127,.45) !important;border-radius:11px !important;',
        'background:transparent !important;color:inherit !important;font:inherit !important;font-size:12px !important;',
        'cursor:pointer !important;pointer-events:auto !important}',
        '.max-electron-senders-panel{position:fixed;top:52px;right:16px;z-index:2147483646;max-width:320px;',
        'max-height:60vh;overflow:auto;padding:10px 12px;border-radius:10px;border:1px solid rgba(127,127,127,.35);',
        'background:rgba(28,28,30,.92);color:#f2f2f2;font:13px/1.45 system-ui,sans-serif;',
        'box-shadow:0 10px 30px rgba(0,0,0,.35)}',
        '.max-electron-senders-panel[hidden]{display:none}',
        '.max-electron-senders-panel strong{display:block;margin-bottom:6px}',
        '.max-electron-senders-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:4px 0}',
        '.max-electron-senders-row span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
        '.max-electron-senders-row button,.max-electron-senders-clear{padding:2px 8px;border:1px solid rgba(255,255,255,.35);',
        'border-radius:6px;background:transparent;color:inherit;font:inherit;cursor:pointer}',
        '.max-electron-senders-clear{margin-top:8px;width:100%}'
      ].join('')
      document.head.appendChild(style)
    }
    const panel = () => document.getElementById('max-electron-senders-panel')
    const render = () => {
      const box = panel()
      if (!box) return
      box.textContent = ''
      const title = document.createElement('strong')
      title.textContent = 'Скрытые отправители'
      box.appendChild(title)
      if (!hidden.size) {
        const empty = document.createElement('div')
        empty.textContent = 'Список пуст'
        box.appendChild(empty)
        return
      }
      for (const item of hidden.values()) {
        const row = document.createElement('div')
        row.className = 'max-electron-senders-row'
        const label = document.createElement('span')
        label.textContent = item.label
        const show = document.createElement('button')
        show.type = 'button'
        show.textContent = 'Показать'
        show.setAttribute('data-sender-key', item.key)
        row.appendChild(label)
        row.appendChild(show)
        box.appendChild(row)
      }
      const clearAll = document.createElement('button')
      clearAll.type = 'button'
      clearAll.className = 'max-electron-senders-clear'
      clearAll.textContent = 'Очистить список'
      clearAll.setAttribute('data-senders-clear', '1')
      box.appendChild(clearAll)
    }
    const ensureUi = () => {
      ensureStyle()
      if (!document.getElementById('max-electron-senders-panel')) {
        const box = document.createElement('div')
        box.id = 'max-electron-senders-panel'
        box.className = 'max-electron-senders-panel'
        box.hidden = true
        box.addEventListener('click', (event) => {
          const target = event.target
          if (!target || typeof target.getAttribute !== 'function') return
          if (target.getAttribute('data-senders-clear')) { event.preventDefault(); clear(); return }
          const key = target.getAttribute('data-sender-key')
          if (key) { event.preventDefault(); restore(key) }
        })
        document.body.appendChild(box)
      }
      // Кнопка живёт ТОЛЬКО в группе кнопок нашего титлбара. Если титлбар
      // ещё не отрисован (инжект фильтра на dom-ready опережает TB_JS), не
      // создаём её вовсе: в body она попадала в поток страницы (на экране
      // входа выглядела вертикальной полосой у края) и её уносило в
      // #max-shell-content, а в титлбар она уже не возвращалась. Повторный
      // вызов ensureUi придёт из MutationObserver, когда титлбар появится.
      const anchor = document.getElementById('max-shell-actions')
      if (!anchor) return
      let toggle = document.getElementById('max-electron-senders-toggle')
      if (!toggle) {
        toggle = document.createElement('button')
        toggle.type = 'button'
        toggle.id = 'max-electron-senders-toggle'
        toggle.className = 'max-electron-senders-toggle'
        toggle.title = 'Скрытые отправители'
        toggle.textContent = 'Фильтр'
        toggle.addEventListener('click', (event) => {
          event.preventDefault()
          event.stopPropagation()
          const box = panel()
          if (!box) return
          box.hidden = !box.hidden
          if (!box.hidden) render()
        })
      }
      // Всегда первая кнопка группы: перед прокруткой и кнопками окна.
      if (toggle.parentElement !== anchor || anchor.firstElementChild !== toggle) {
        anchor.insertBefore(toggle, anchor.firstElementChild || null)
      }
    }
    const decorate = () => {
      for (const block of blocks()) {
        if (block.classList.contains('messageWrapper--isOut')) continue
        if (block.querySelector('[' + BUTTON + ']')) continue
        const name = authorName(block)
        const avatar = authorAvatar(block)
        if (!name && !avatar) continue
        const button = document.createElement('button')
        button.type = 'button'
        button.setAttribute(BUTTON, '1')
        button.textContent = '\u00d7'
        button.title = name ? 'Скрыть сообщения: ' + name : 'Скрыть сообщения этого отправителя'
        block.appendChild(button)
        if (name) block.setAttribute('max-electron-author', name)
      }
    }
    document.addEventListener('click', (event) => {
      const target = event.target
      if (!target || typeof target.closest !== 'function') return
      const button = target.closest('[' + BUTTON + ']')
      if (!button) return
      const block = button.closest('.messageWrapper')
      if (!block) return
      event.preventDefault()
      event.stopPropagation()
      hide(block)
    }, true)
    // Клик мимо панели (по странице, по чату, по титлбару) закрывает список.
    // Клик по самой кнопке «Фильтр» сюда не доходит: её обработчик зовёт
    // stopPropagation и сам переключает панель.
    document.addEventListener('click', (event) => {
      const box = panel()
      if (!box || box.hidden) return
      const target = event.target
      if (!target || typeof target.closest !== 'function') return
      if (target.closest('#max-electron-senders-panel')) return
      if (target.closest('#max-electron-senders-toggle')) return
      box.hidden = true
    })
    new MutationObserver(() => { ensureUi(); decorate(); apply() })
      .observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'aria-label'] })
    window.__maxSenderFilter = { sync, apply, applyChatList, hide, restore, clear, hidden: () => Array.from(hidden.values()), enabled: () => enabled, isHiddenNotification }
    ensureUi()
    decorate()
    apply()
    render()
    // Список чатов виртуализирован и перерисовывается Svelte'ом; подстраховка
    // на случай обновления только классами (MutationObserver смотрит не всё).
    if (typeof setInterval === 'function') setInterval(applyChatList, 1500)
    return 'installed'
  })()`
}

// Разовый снимок разметки чата: теги, классы, атрибуты, длины текста и пути
// картинок — без текста сообщений. Нужен, чтобы подбирать селекторы по факту,
// а не по догадке из минифицированного бандла.
function domProbeScript () {
  return `(() => {
    if (location.origin !== 'https://web.max.ru') return ''
    const tidy = (value) => String(value || '').replace(/\s+/g, ' ').trim()
    const pathOf = (src) => { try { return new URL(src, location.href).pathname } catch (_) { return String(src).slice(0, 160) } }
    const describe = (node, depth) => {
      if (!node || node.nodeType !== 1 || depth > 3) return null
      const attrs = {}
      for (const attribute of Array.from(node.attributes || [])) {
        if (attribute.name === 'class' || attribute.name === 'style') continue
        attrs[attribute.name] = String(attribute.value).slice(0, 120)
      }
      const cls = String(node.className || '').slice(0, 160)
      const entry = { tag: node.tagName.toLowerCase(), cls, attrs, textLen: tidy(node.textContent).length }
      if (/author|name|title|header|info/i.test(cls)) entry.text = tidy(node.textContent).slice(0, 80)
      if (node.tagName === 'IMG') entry.img = pathOf(node.currentSrc || node.src || '')
      const children = []
      for (const child of Array.from(node.children || [])) {
        const described = describe(child, depth + 1)
        if (described) children.push(described)
      }
      if (children.length) entry.children = children.slice(0, 12)
      return entry
    }
    const blocks = Array.from(document.querySelectorAll('.messageWrapper')).slice(-4)
    const sidebar = (() => {
      const out = {}
      try {
        const lists = Array.from(document.querySelectorAll('[class*="scrollListScrollable"]'))
        out.lists = lists.map((node) => String(node.className || '').slice(0, 160))
        out.cellsInList = document.querySelectorAll('[class*="scrollListScrollable"] .cell').length
        out.cellsAll = document.querySelectorAll('.cell').length
        out.dataIndex = document.querySelectorAll('[data-index]').length
        out.previewHidden = document.querySelectorAll('.max-electron-hidden-sender-preview').length
        const filter = window.__maxSenderFilter
        out.filterEnabled = !!(filter && typeof filter.enabled === 'function' && filter.enabled())
        out.hiddenLabels = filter && typeof filter.hidden === 'function' ? filter.hidden().map((item) => item.label).slice(0, 10) : null
        const cell = document.querySelector('.cell')
        if (cell) {
          out.cell = describe(cell, 0)
          const direct = Array.prototype.slice.call(cell.children || []).find((child) => child.classList && child.classList.contains('text'))
          const textNode = direct || cell.querySelector('.text')
          out.text = textNode ? { cls: String(textNode.className || '').slice(0, 120), text: tidy(textNode.textContent).slice(0, 120) } : null
        }
      } catch (e) { out.error = String((e && e.message) || e) }
      return out
    })()
    return JSON.stringify({
      origin: location.origin,
      titlebar: !!document.getElementById('max-shell-actions'),
      filterInstalled: !!window.__maxSenderFilter,
      hideButtons: document.querySelectorAll('[max-electron-hide-sender]').length,
      blocks: blocks.map((block) => describe(block, 0)),
      sidebar
    })
  })()`
}

// ---------------------------------------------------------------------------
// Лимит HTTP-кэша Chromium (--disk-cache-size, в байтах). 0 = без лимита.
// 10 ГБ по умолчанию: профиль MAX (~/.config/MAX/Cache) иначе растёт бесконечно.
// ---------------------------------------------------------------------------
const CACHE_LIMIT_DEFAULT_MB = 10240
const CACHE_LIMIT_CHOICES = [
  { mb: 10240, label: '10 ГБ (по умолчанию)' },
  { mb: 5120, label: '5 ГБ' },
  { mb: 2048, label: '2 ГБ' },
  { mb: 1024, label: '1 ГБ' },
  { mb: 512, label: '512 МБ' },
  { mb: 0, label: 'Без ограничения' }
]
function normalizeCacheLimitMB (value) {
  if (value === 0 || value === '0') return 0
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return CACHE_LIMIT_DEFAULT_MB
  return Math.round(n)
}
function cacheLimitBytes (mb) {
  const value = normalizeCacheLimitMB(mb)
  return value > 0 ? value * 1024 * 1024 : 0
}

module.exports = { normalizeTheme, chatUrlFrom, themeStorageScript, openChatDevtoolsScript, x11WindowRoleArgs, setChatPopoutRole, chatPopoutDecorationReady, applyChatPopoutRoleWithRetries, readX11EnvironmentFromSession, x11DisplayEnvironment, readX11EnvironmentFromProcess, handlePopoutFullscreenKey, chatPopoutScript, stableSenderHash, normalizeSenderName, senderAvatarPath, senderFilterKey, normalizeHiddenSenders, senderFilterScript, domProbeScript, CACHE_LIMIT_DEFAULT_MB, CACHE_LIMIT_CHOICES, normalizeCacheLimitMB, cacheLimitBytes }
