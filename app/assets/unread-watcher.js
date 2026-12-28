// Непрочитанные СООБЩЕНИЯ (не чаты). Выполняется в главном мире страницы
// (инжект из main.js), поэтому видит реальный DOM web.max.ru и window.maxShell.
//
// Источник числа: у каждого чата в сайдбаре есть бейдж непрочитанных.
// Клиент обновляется и меняет разметку, поэтому поддерживаем ДВА варианта:
//   * актуальный (с 2026-11): span.counter.counter--themed без counter--s —
//     счётчик СООБЩЕНИЙ в строке чата;
//   * прежний: div.badgeIcon.badgeIcon--20 (на случай отката/старого кеша).
// Счётчики папок («Все 4», «Новые 1») — counter--s / badgeIcon--16 — это число
// ЧАТОВ, их НЕ считаем. Время «14:22» — не число, отметки/пины — без числового
// текста, parseInt отбрасывает и их.
//
// Рендер иконки трея: на canvas рисуем базовую иконку (передана из main как
// dataURL) + красный кружок с числом справа-сверху, отдаём dataURL в main.
(() => {
  if (window.__maxUnreadWatcherInstalled) return
  window.__maxUnreadWatcherInstalled = true

  const BASE = window.__MAX_TRAY_BASE__ || {}

  // Селекторы в порядке приоритета. Первый непустой набор и берём: держать
  // оба одновременно нельзя — при смене разметки старые узлы могут ещё жить
  // в DOM и дать двойной счёт.
  const MESSAGE_SELECTORS = [
    'span.counter--themed:not(.counter--s)', // клиент 2026-11
    'div[class*="badgeIcon--20"]'            // прежняя разметка
  ]

  function countMessages () {
    for (const sel of MESSAGE_SELECTORS) {
      const nodes = document.querySelectorAll(sel)
      if (!nodes.length) continue
      let total = 0
      nodes.forEach((b) => {
        const t = (b.textContent || '').trim()
        const n = parseInt(t, 10)
        if (Number.isInteger(n) && n >= 1) total += n
      })
      return total
    }
    return 0
  }

  const SIZES = Object.keys(BASE).map(Number).filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b)

  function renderTray (n, size) {
    const base = BASE[String(size)]
    if (!base) return Promise.resolve(null)
    const c = document.createElement('canvas')
    c.width = size
    c.height = size
    const ctx = c.getContext('2d')
    return new Promise((resolve) => {
      const img = new Image()
      img.onload = () => {
        ctx.clearRect(0, 0, size, size)
        ctx.drawImage(img, 0, 0, size, size)
        if (n > 0) {
          // На 16-пиксельной иконке (трей Windows) угловой кружок с цифрой
          // после системного даунскейла не читается: цифра превращается в
          // светлое пятно. Поэтому для size <= 16 рисуем красный диск почти
          // на всю иконку с крупной цифрой по центру. На 24+ (MATE) оставляем
          // привычный уголок, чтобы сама иконка оставалась видна.
          const compact = size <= 16
          const r = compact ? Math.round(size * 0.45) : Math.round(size * 0.34)
          const cx = compact ? Math.round(size / 2) : size - r
          const cy = compact ? Math.round(size / 2) : r
          ctx.fillStyle = '#DD2C00'
          ctx.beginPath()
          ctx.arc(cx, cy, r, 0, Math.PI * 2)
          ctx.fill()
          const label = n > 99 ? (compact ? '99' : '99+') : String(n)
          if (!compact) {
            ctx.lineWidth = Math.max(1, Math.round(size * 0.05))
            ctx.strokeStyle = '#ffffff'
            ctx.stroke()
          }
          // шрифт по числу символов: 1 цифра крупнее, 3 — мельче
          const scale = compact
            ? (label.length === 1 ? 0.62 : (label.length === 2 ? 0.48 : 0.38))
            : (label.length === 1 ? 0.5 : (label.length === 2 ? 0.44 : 0.34))
          ctx.fillStyle = '#ffffff'
          ctx.font = 'bold ' + Math.round(size * scale) + 'px sans-serif'
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.fillText(label, cx, cy + Math.round(size * 0.02))
        }
        resolve(c.toDataURL('image/png'))
      }
      img.onerror = () => resolve(null)
      img.src = base
    })
  }

  let last = -1
  async function tick () {
    const n = countMessages()
    if (n === last) return
    last = n
    const icons = {}
    for (const size of SIZES) icons[size] = await renderTray(n, size)
    const icon1x = SIZES.length ? icons[SIZES[0]] : null
    const icon2x = SIZES.length > 1 ? icons[SIZES[1]] : null
    if (window.maxShell && typeof window.maxShell.setUnread === 'function') {
      window.maxShell.setUnread({ n, icon1x, icon2x })
    }
  }

  // Svelte пересоздаёт узлы списка — следим за DOM + страховочный полл
  new MutationObserver(tick).observe(document.body, {
    childList: true, subtree: true, characterData: true
  })
  setInterval(tick, 2000)
  tick()
})()
