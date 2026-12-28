// Дедупликация системных уведомлений. web.max.ru иногда показывает ОДНО
// сообщение дважды (подтверждено D-Bus-мониторингом 2026-10-21: «❕Отбой
// беспилотной опасности» в 21:06 и снова в 21:07, 53 сек — ре-синк WebSocket
// повторно обрабатывает последнее сообщение как новое). PushMessaging/флаги
// это НЕ лечат — источник в логике самого клиента.
//
// Перехватываем глобальный Notification, запоминаем (title+body), подавляем
// точный повтор в окне DEDUPE_WINDOW_MS.
//
// Клиент использует только: new Notification(...), addEventListener('click'),
// close() (см. метод show в чанках). Поэтому подавленное уведомление заменяем
// лёгким фейком с этими методами; клик по ПЕРВОМУ (реальному) уведомлению
// работает как раньше.
//
// Здесь же — подавление уведомлений отправителей из локального фильтра
// («Скрывать выбранных отправителей»): если автор в списке скрытых, сообщение
// в чате не видно, а уведомление о нём всё равно всплывало.
(() => {
  if (window.__maxNotifDedupeInstalled) return
  window.__maxNotifDedupeInstalled = true

  const DEDUPE_WINDOW_MS = 60 * 1000   // окно подавления повторов
  const MAX_SEEN = 200                 // не раздувать Map
  const seen = new Map()               // key -> timestamp первого показа
  const OriginalNotification = window.Notification

  function keyOf (title, body) {
    return (title || '') + '\u0001' + (body || '')
  }

  // --- Скрытые отправители: не показывать уведомления о их сообщениях. ---
  // Основной матчинг живёт в фильтре (window.__maxSenderFilter.
  // isHiddenNotification): там же ключи/hash/список. Здесь — вызов и запасной
  // путь по localStorage, если фильтр ещё не установлен (или поп-аут чата).
  const HIDDEN_STORAGE_KEY = '__max_electron_hidden_senders_v1'
  const FILTER_ON_KEY = '__max_electron_sender_filter_on_v1'
  const SILENT_SUFFIX = /\s*\u{1F515}\s*$/u
  const norm = (v) => String(v || '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase()

  function fallbackHiddenNotification (title, body) {
    try {
      if (localStorage.getItem(FILTER_ON_KEY) === '0') return false
      const raw = JSON.parse(localStorage.getItem(HIDDEN_STORAGE_KEY) || '[]')
      if (!Array.isArray(raw) || !raw.length) return false
      const names = new Set()
      const add = (v) => { const n = norm(String(v || '').replace(SILENT_SUFFIX, '')); if (n) names.add(n) }
      add(title)
      const m = /^(.{1,80}?):\s/.exec(String(body || ''))
      if (m) add(m[1])
      if (!names.size) return false
      const labels = new Set()
      for (const item of raw) {
        const label = String((item && item.label) || '').trim()
        const full = norm(label)
        if (!full) continue
        labels.add(full)
        // «Иван Петров» в заголовке сообщения -> «Иван П.» в превью и теле
        // уведомления (sender.shortName у MAX).
        const parts = label.split(/\s+/).filter(Boolean)
        if (parts.length >= 2) {
          const rest = parts.slice(1).join(' ')
          labels.add(norm(parts[0] + ' ' + rest[0] + '.'))
          labels.add(norm(parts[0] + ' ' + rest[0]))
        }
      }
      for (const name of names) if (labels.has(name)) return true
    } catch (_) {}
    return false
  }

  function isHiddenNotification (title, body, icon) {
    try {
      const filter = window.__maxSenderFilter
      if (filter && typeof filter.isHiddenNotification === 'function') {
        return !!filter.isHiddenNotification(title, body, icon)
      }
    } catch (_) {}
    return fallbackHiddenNotification(title, body)
  }

  function fakeNotification () {
    return {
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
      close: () => {},
      onclick: null,
      onclose: null,
      onerror: null,
      onshow: null
    }
  }

  // Звук уведомления клиент запускает (playSound) в той же синхронной
  // последовательности, что и new Notification(...): canPush -> playSound ->
  // show(). Поэтому запоминаем элемент, у которого только что вызвали play(),
  // и при подавлении уведомления глушим именно его (окно 50 мс — звук
  // уведомления стартует за микросекунды до конструктора).
  let recentAudio = null
  try {
    const proto = window.HTMLMediaElement && window.HTMLMediaElement.prototype
    if (proto && typeof proto.play === 'function') {
      const origPlay = proto.play
      proto.play = function () {
        recentAudio = { el: this, at: Date.now() }
        return origPlay.apply(this, arguments)
      }
    }
  } catch (_) {}
  function silenceNotificationSound () {
    if (!recentAudio) return false
    const { el, at } = recentAudio
    recentAudio = null
    if (Date.now() - at > 50) return false
    try {
      if (typeof el.pause === 'function') el.pause()
      if (typeof el.currentTime === 'number') el.currentTime = 0
      return true
    } catch (_) { return false }
  }

  function WrappedNotification (title, opts) {
    const body = (opts && opts.body) || ''
    const icon = (opts && (opts.icon || opts.badge)) || ''
    // Скрытый отправитель: сообщение в чате отфильтровано, значит и
    // уведомление о нём показывать не нужно (как и повтор — молча).
    if (isHiddenNotification(title, body, icon)) {
      silenceNotificationSound()
      return fakeNotification()
    }
    const key = keyOf(title, body)
    const now = Date.now()
    const first = seen.get(key)
    if (first !== undefined && (now - first) < DEDUPE_WINDOW_MS) {
      return fakeNotification()
    }
    seen.set(key, now)
    // прореживаем протухшие записи, чтобы Map не рос бесконечно
    if (seen.size > MAX_SEEN) {
      for (const [k, t] of seen) {
        if (now - t >= DEDUPE_WINDOW_MS) seen.delete(k)
      }
    }
    return new OriginalNotification(title, opts)
  }

  // Статика (permission/requestPermission) должна сохраниться — клиент её
  // читает через свой обёрточный класс fp.
  WrappedNotification.prototype = OriginalNotification.prototype
  try {
    Object.defineProperty(WrappedNotification, 'permission', {
      configurable: true,
      get: () => OriginalNotification.permission
    })
  } catch (e) {}
  try {
    WrappedNotification.requestPermission = (...a) => OriginalNotification.requestPermission(...a)
  } catch (e) {}
  try {
    WrappedNotification.maxActions = OriginalNotification.maxActions
  } catch (e) {}

  window.Notification = WrappedNotification

  // window.focus() НЕ показывает окно, скрытое в трей через hide()
  // (close-to-tray). Клиент по клику на уведомление делает window.focus() +
  // close() + openChat(...), поэтому при скрытом окне уведомление просто
  // закрывалось, а окно не появлялось. Подменяем focus() на показ окна через
  // IPC (showWindow идемпотентен: если окно видимо — просто фокус).
  try {
    const origFocus = window.focus.bind(window)
    window.focus = function () {
      try {
        if (window.maxShell && typeof window.maxShell.show === 'function') {
          window.maxShell.show()
          return
        }
      } catch (e) {}
      return origFocus()
    }
  } catch (e) {}
})()
