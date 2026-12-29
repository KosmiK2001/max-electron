/* media-guard.js — «постер + клик» для видео/GIF/кружков в MAX Desktop.
 *
 * Включается, когда в конфиге mediaAutoplay === false. Скрипт находит все
 * <video> (обычные видео в чате, GIF-ки и кружки — это тоже <video>),
 * запоминает их источники, снимает src/autoplay/preload и рисует поверх
 * постера кнопку ▶. По нажатию источники возвращаются, видео грузится и
 * проигрывается. Видео, которое MAX создаёт сразу после действия
 * пользователя (открытие полноэкранного просмотрщика, клик по кружку),
 * не трогаем: там запуск уже инициирован кликом.
 */
;(() => {
  if (window.__maxShellMedia) return 'ok'

  const STYLE_ID = 'max-shell-media-style'
  const GATE_CLASS = 'max-shell-media-gate'
  const HOST_CLASS = 'max-shell-media-host'
  const HOST_BLOCKED_CLASS = 'max-shell-media-blocked'
  const GESTURE_WINDOW_MS = 1500
  const SWEEP_MS = 1200

  let auto = window.__MAX_MEDIA_AUTOPLAY__ !== false
  let lastGesture = 0

  const markGesture = () => { lastGesture = Date.now() }
  document.addEventListener('pointerdown', markGesture, true)
  document.addEventListener('touchstart', markGesture, true)
  document.addEventListener('keydown', markGesture, true)

  const ensureStyle = () => {
    if (document.getElementById(STYLE_ID)) return
    const st = document.createElement('style')
    st.id = STYLE_ID
    st.textContent = [
      '.' + HOST_CLASS + '{position:relative !important}',
      '.' + GATE_CLASS + '{position:absolute;z-index:50;margin:0;padding:0;border:0;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.12);cursor:pointer;overflow:hidden;border-radius:inherit}',
      '.' + GATE_CLASS + ' .max-shell-media-gate-btn{display:flex;align-items:center;justify-content:center;gap:6px;min-width:44px;height:44px;padding:0 12px;border-radius:22px;background:rgba(0,0,0,.55);color:#fff;font:600 13px/1 system-ui,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.35)}',
      '.' + GATE_CLASS + ':hover .max-shell-media-gate-btn{background:rgba(0,0,0,.72)}',
      '.' + GATE_CLASS + ' svg{width:20px;height:20px;fill:currentColor;display:block}',
      '.' + GATE_CLASS + '--placeholder{background:#1f2023}',
      // Прячем родные контролы MAX (кнопка play и кольцо-спиннер «буферизации»):
      // без источника видео не дождётся canplay и спиннер крутится вечно,
      // хотя ничего не скачивается. Оставляем только сам <video> (постер) и
      // нашу кнопку ▶.
      '.' + HOST_CLASS + '.' + HOST_BLOCKED_CLASS + ' > *:not(video):not(.' + GATE_CLASS + '){visibility:hidden !important}'
    ].join('')
    ;(document.head || document.documentElement).appendChild(st)
  }

  const hasPreview = (video) => {
    if (video.getAttribute && video.getAttribute('poster')) return true
    const parent = video.parentElement
    try {
      if (parent && /url\(/.test(String(getComputedStyle(parent).backgroundImage || ''))) return true
      if (parent && parent.querySelector && parent.querySelector('img')) return true
      if (/url\(/.test(String(getComputedStyle(video).backgroundImage || ''))) return true
    } catch (_) {}
    return false
  }

  const gateLabel = (video) => {
    const parent = video.parentElement
    if (parent && parent.querySelector && parent.querySelector('.mark')) return 'GIF'
    return 'Видео'
  }

  const positionGate = (gate, video, host) => {
    if (!gate || !video || !host) return
    let pr, vr
    try {
      pr = host.getBoundingClientRect()
      vr = video.getBoundingClientRect()
    } catch (_) { return }
    if (!vr || !vr.width || !vr.height) return
    gate.style.left = (vr.left - pr.left + (host.scrollLeft || 0)) + 'px'
    gate.style.top = (vr.top - pr.top + (host.scrollTop || 0)) + 'px'
    gate.style.width = vr.width + 'px'
    gate.style.height = vr.height + 'px'
  }

  const isTightHost = (video, host) => {
    // Скрывать родные контролы MAX можно только у компактного контейнера
    // видео (сам пузырь/плеер), а не у body или полноэкранного слоя:
    // иначе правило visibility:hidden накроет всю соседнюю вёрстку.
    try {
      const hr = host.getBoundingClientRect()
      const vr = video.getBoundingClientRect()
      if (!hr.width || !hr.height || !vr.width || !vr.height) return false
      return hr.width * hr.height <= vr.width * vr.height * 2.5 + 1000
    } catch (_) { return false }
  }

  const removeGate = (video) => {
    const gate = video.__maxShellGate
    const host = (gate && gate.parentElement) || video.parentElement
    if (host && host.classList) {
      host.classList.remove(HOST_BLOCKED_CLASS)
      if (!host.querySelector || !host.querySelector('.' + GATE_CLASS)) host.classList.remove(HOST_CLASS)
    }
    if (gate && gate.parentNode) gate.parentNode.removeChild(gate)
    video.__maxShellGate = null
  }

  const addGate = (video) => {
    if (video.__maxShellGate && video.__maxShellGate.isConnected !== false) return
    const host = video.parentElement
    if (!host || host === document.body || host === document.documentElement) return
    ensureStyle()
    if (host.classList && !host.classList.contains(HOST_CLASS)) host.classList.add(HOST_CLASS)
    if (host.classList && isTightHost(video, host)) host.classList.add(HOST_BLOCKED_CLASS)
    const preview = hasPreview(video)
    const gate = document.createElement('button')
    gate.type = 'button'
    gate.className = GATE_CLASS + (preview ? '' : ' ' + GATE_CLASS + '--placeholder')
    gate.title = 'Нажмите, чтобы загрузить и воспроизвести'
    gate.setAttribute('aria-label', 'Загрузить и воспроизвести')
    gate.innerHTML = '<span class="max-shell-media-gate-btn"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>' +
      (preview ? '' : '<span>' + gateLabel(video) + '</span>') + '</span>'
    gate.addEventListener('click', (e) => {
      if (e && e.preventDefault) e.preventDefault()
      if (e && e.stopPropagation) e.stopPropagation()
      allow(video)
    })
    gate.addEventListener('pointerdown', (e) => { if (e && e.stopPropagation) e.stopPropagation() })
    host.appendChild(gate)
    video.__maxShellGate = gate
    positionGate(gate, video, host)
    if (typeof ResizeObserver === 'function' && !video.__maxShellRO) {
      try {
        video.__maxShellRO = new ResizeObserver(() => {
          if (video.__maxShellGate) positionGate(video.__maxShellGate, video, video.parentElement)
        })
        video.__maxShellRO.observe(video)
      } catch (_) {}
    }
  }

  const stubPlay = (video) => {
    if (video.__maxShellStubPlay) return
    video.__maxShellStubPlay = true
    // Пока видео заблокировано, приложение MAX всё равно пытается вызвать
    // play() при появлении в зоне видимости. Заглушка не даёт запросу уйти
    // и не поднимает ошибку «источник недоступен»; настоящий play() вернём
    // при снятии блокировки.
    try { video.play = function () { return Promise.resolve() } } catch (_) {}
  }

  const unstubPlay = (video) => {
    if (!video.__maxShellStubPlay) return
    video.__maxShellStubPlay = false
    try { delete video.play } catch (_) {}
    try { if (video.play !== HTMLMediaElement.prototype.play) video.play = HTMLMediaElement.prototype.play } catch (_) {}
  }

  const block = (video) => {
    if (auto) return
    if (!video || video.tagName !== 'VIDEO') return
    // <video>, добавленный MAX напрямую в body/html (служебный/скрытый плеер),
    // не трогаем: его «хост» — вся страница, и оверлей/скрытие соседей
    // превратили бы окно в пустое белое поле.
    const parent = video.parentElement
    if (!parent || parent === document.body || parent === document.documentElement) return
    if (video.dataset && video.dataset.maxShellAllowed === '1') return
    if (video.dataset && video.dataset.maxShellBlocked === '1') { addGate(video); return }
    if (video.srcObject) return
    // Жест разрешает воспроизведение только там, где MAX создаёт <video>
    // именно в ответ на клик: полноэкранный просмотрщик (вне .messageWrapper)
    // и кружок (.videoMessage). Видео и GIF в пузыре сообщения, появившиеся
    // после клика по чату в списке, — это обычный автозапуск, их блокируем.
    const inMessage = !!(video.closest && video.closest('.messageWrapper'))
    const inVideoMessage = !!(video.closest && video.closest('.videoMessage'))
    if (Date.now() - lastGesture < GESTURE_WINDOW_MS && (!inMessage || inVideoMessage)) {
      if (video.dataset) video.dataset.maxShellAllowed = '1'
      return
    }
    const sources = Array.from(video.querySelectorAll ? video.querySelectorAll('source') : []).filter((s) => s.getAttribute('src'))
    const direct = video.getAttribute ? video.getAttribute('src') : null
    if (!sources.length && !direct) return
    stubPlay(video)
    if (direct) {
      video.dataset.maxShellSrc = direct
      video.removeAttribute('src')
    }
    for (const s of sources) {
      s.dataset.maxShellSrc = s.getAttribute('src')
      s.removeAttribute('src')
    }
    if (video.hasAttribute('autoplay')) {
      video.dataset.maxShellHadAutoplay = '1'
      video.removeAttribute('autoplay')
    }
    try { video.autoplay = false } catch (_) {}
    if (video.hasAttribute('preload')) video.dataset.maxShellPreload = video.getAttribute('preload')
    video.setAttribute('preload', 'none')
    video.dataset.maxShellBlocked = '1'
    try { video.pause() } catch (_) {}
    try { video.load() } catch (_) {}
    addGate(video)
  }

  const allow = (video) => {
    if (!video || !video.dataset) return
    const wasBlocked = video.dataset.maxShellBlocked === '1'
    video.dataset.maxShellAllowed = '1'
    delete video.dataset.maxShellBlocked
    removeGate(video)
    if (!wasBlocked) return
    unstubPlay(video)
    if (video.dataset.maxShellSrc) {
      video.setAttribute('src', video.dataset.maxShellSrc)
      delete video.dataset.maxShellSrc
    }
    for (const s of Array.from(video.querySelectorAll ? video.querySelectorAll('source') : [])) {
      if (s.dataset && s.dataset.maxShellSrc) {
        s.setAttribute('src', s.dataset.maxShellSrc)
        delete s.dataset.maxShellSrc
      }
    }
    delete video.dataset.maxShellHadAutoplay
    if (video.dataset.maxShellPreload !== undefined) {
      if (video.dataset.maxShellPreload === '') video.removeAttribute('preload')
      else video.setAttribute('preload', video.dataset.maxShellPreload)
      delete video.dataset.maxShellPreload
    } else {
      video.removeAttribute('preload')
    }
    try { video.load() } catch (_) {}
    try {
      const p = HTMLMediaElement.prototype.play.call(video)
      if (p && typeof p.catch === 'function') p.catch(() => {})
    } catch (_) {}
  }

  const sweep = () => {
    if (auto) return
    for (const video of Array.from(document.querySelectorAll ? document.querySelectorAll('video') : [])) {
      block(video)
      const gate = video.__maxShellGate
      if (gate && gate.isConnected !== false && video.parentElement) positionGate(gate, video, video.parentElement)
    }
  }

  const setAuto = (value) => {
    auto = value !== false
    window.__MAX_MEDIA_AUTOPLAY__ = auto
    if (auto) {
      // Автоплей включён: снимаем блокировки и возвращаем источники.
      for (const video of Array.from(document.querySelectorAll ? document.querySelectorAll('video[data-max-shell-blocked="1"]') : [])) {
        allow(video)
      }
      return 'auto'
    }
    sweep()
    return 'click'
  }

  if (typeof MutationObserver === 'function') {
    try {
      new MutationObserver((mutations) => {
        if (auto) return
        for (const m of mutations) {
          if (m.type === 'childList') {
            for (const node of m.addedNodes || []) {
              if (!node || node.nodeType !== 1) continue
              if (node.tagName === 'VIDEO') block(node)
              else if (node.querySelectorAll) for (const v of Array.from(node.querySelectorAll('video'))) block(v)
            }
          } else if (m.type === 'attributes' && m.target && m.target.tagName) {
            const el = m.target
            if (el.tagName === 'SOURCE') {
              const v = el.closest && el.closest('video')
              if (v && el.getAttribute('src')) block(v)
            } else if (el.tagName === 'VIDEO' && (m.attributeName === 'src' || m.attributeName === 'autoplay')) {
              if (el.getAttribute('src') || m.attributeName === 'autoplay') block(el)
            }
          }
        }
      }).observe(document.documentElement || document, {
        childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'autoplay']
      })
    } catch (_) {}
  }

  if (!auto) sweep()
  setInterval(sweep, SWEEP_MS)

  window.__maxShellMedia = { setAuto, sweep, allow, block, status: () => ({ auto, lastGesture, blocked: document.querySelectorAll('video[data-max-shell-blocked="1"]').length }) }
  return 'ok'
})()
