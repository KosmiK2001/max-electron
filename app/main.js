'use strict'

// MAX Desktop — чистая Electron-обёртка над веб-клиентом web.max.ru.
// Только встроенные модули Electron, без внешних npm-зависимостей:
// весь код аудируем (в этом смысл проекта).

const { app, BrowserWindow, Tray, Menu, MenuItem, nativeImage, shell, session, ipcMain } = require('electron')
const fs = require('fs')
const { normalizeTheme, chatUrlFrom, themeStorageScript, openChatDevtoolsScript, chatPopoutScript, senderFilterScript, domProbeScript, normalizeHiddenSenders, x11WindowRoleArgs, setChatPopoutRole, chatPopoutDecorationReady, applyChatPopoutRoleWithRetries, x11DisplayEnvironment, handlePopoutFullscreenKey, CACHE_LIMIT_DEFAULT_MB, CACHE_LIMIT_CHOICES, normalizeCacheLimitMB, cacheLimitBytes } = require('./features')
const { join } = require('path')

// Electron may sanitize the process environment after startup. Keep only the
// X11 connection variables that xprop needs; parent env reader whitelists keys.
const x11Env = x11DisplayEnvironment(process.env)

const WEB_URL = 'https://web.max.ru/'
const APP_NAME = 'MAX'
const IS_MAC = process.platform === 'darwin'

// ---------------------------------------------------------------------------
// Сетевая поверхность движка — БЕЛЫЙ СПИСОК.
//
// Фоновые службы Chromium (connectivity check clients3.google.com, CRL-сеты,
// component update, variations, domain reliability, googleadservices) звонят
// на хосты Google. На этой машине их IP лежат в ipset youtube.ip/google.ip,
// mangle-цепочка VPN ставит трафику метку 0xa1, и служебщина движка молча
// уходит в fastvpn-туннели, где TLS ломается (net_error -107) с
// экспоненциальным ретраем — бесполезный шум И незваный гость в
// инфраструктуре обхода.
//
// --disable-background-networking и компания (проверено 2026-10-19) ЭТОГО НЕ
// Лечат: соединения к 1e100.net остаются. Поэтому режем на уровне резолвера:
// MAP * ~NOTFOUND + EXCLUDE нужных доменов. Побочный эффект, который нам
// только на руку: приложение больше не может сходить ни на один чужой хост —
// ровно то «ограничить всё, что не требуется» из ТЗ.
//
// Белый список — по НАБЛЮДАЕМОМУ трафику (netlog движка + tcpdump SNI с
// привязкой сокетов к процессу electron, 2026-10-19), а не по догадке из HTML:
//   web.max.ru / max.ru     страница и база
//   st.max.ru               ассеты (155.212.204.143)
//   i.oneme.ru              АВАТАРЫ/КАРТИНКИ (155.212.204.142/.26/.68)
//   api.oneme.ru            API (155.212.204.150/.194/.90)
//   web.api.vk.ru           VK-API (87.240.137.x)
//   max2-*.vkuser.net       ФОТО/ФАЙЛЫ (178.237.21.x)
//   iv/vu/maxvd*.okcdn.ru   ВИДЕО (185.16.148.0, 83.222.28.17, 130.49.x)
//   ok.ru / *.ms.ok.ru      VK-семейство (push)
// Проверено: НИ ОДИН из этих IP не входит в ipset'ы обхода (youtube.ip,
// google.ip, …) — приложение ходит напрямую.
//
// СОЗНАТЕЛЬНО ВЫРЕЗАНО (не входит в список):
//   * sdk-api.apptracer.ru — VK-аналитика/телеметрия (в коде — обёртка
//     apptracer_wrapped__, фон-события; к работе клиента не ответственна);
//   * *.gvt1.com / redirector.gvt1.com — Google-загрузчик (component update);
//   * *.google.com / 1e100.net — connectivity check, CRL, variations,
//     domain reliability, googleadservices.
// Именно эти адреса попадают в ipset'ы обхода и уходят в fastvpn-туннели
// (net_error -107 с экспоненциальным ретраем).
//
// ВАЖНО про синтаксис (сожгли два прогона на этом): Grammar = список правил
// через запятую, и КАЖДОЕ исключение требует СВОЙ ключевое слово EXCLUDE:
//   MAP * ~NOTFOUND, EXCLUDE a.ru, EXCLUDE *.b.ru
// Один «EXCLUDE a, b, c» парсер принимает только первый элемент, остальные —
// "Failed parsing rule" (хост остаётся NOTFOUND).
//
// Переключатели подаются ДО app.ready() (иначе игнорируются).
// ---------------------------------------------------------------------------
const NET_ALLOWLIST = [
  'max.ru', '*.max.ru',
  'oneme.ru', '*.oneme.ru',
  'vk.ru', '*.vk.ru',
  'vkuser.net', '*.vkuser.net',
  'okcdn.ru', '*.okcdn.ru',
  'ok.ru', '*.ok.ru',
  'localhost', '127.0.0.1',
]

for (const sw of [
  'disable-background-networking',
  'disable-component-update',
  'disable-domain-reliability',
  'disable-client-side-phishing-detection',
  'disable-field-trial-config',
  'disable-sync',
  'disable-default-apps',
]) {
  app.commandLine.appendSwitch(sw)
}
app.commandLine.appendSwitch('disable-features', [
  'NetworkTimeServiceQuerying',      // time.google.com
  'OptimizationHints',               // предсказания переходов
  'InterestFeedContentSuggestions',
  'Translate',                       // translate.googleapis.com
  'MediaRouter',                     // cast-дискавери
].join(','))
app.commandLine.appendSwitch('host-resolver-rules',
  'MAP * ~NOTFOUND' + NET_ALLOWLIST.map(d => ', EXCLUDE ' + d).join(''))

// Пользовательский агент: десктопный Chrome. Важно: web.max.ru по мобильному UA
// предлагает скачать приложение, а по UA с "Electron" может отдать урезанную
// версию — поэтому подменяем на чистый Chrome.
const UA_PLATFORM = process.platform === 'win32'
  ? 'Windows NT 10.0; Win64; x64'
  : (IS_MAC ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64')
const USER_AGENT = `Mozilla/5.0 (${UA_PLATFORM}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36`

// ---------------------------------------------------------------------------
// Конфигурация: ~/.config/max-electron/config.json (geometry + настройки)
// ---------------------------------------------------------------------------
const CONFIG_PATH = join(app.getPath('userData'), 'config.json')
const DEFAULTS = {
  tray: true,              // иконка в трее
  startMinimized: false,   // старт свёрнутым в трей
  closeToTray: true,       // крестик прячет окно, а не выходит
  notifications: true,     // показывать системные уведомления
  quietMode: false,        // не мигать рамкой при новых сообщениях
  proxy: '',               // напр. 'http://127.0.0.1:8080' или 'socks5://...'
  theme: 'system',
  openChatShortcut: true,
  openChatFullscreen: false,
  hiddenSenders: [],       // список скрытых отправителей (локальный фильтр)
  hideSelectedSenders: true, // применять локальный фильтр отправителей
  cacheLimitMB: CACHE_LIMIT_DEFAULT_MB, // лимит HTTP-кэша Chromium, МБ (0 = без лимита)
  mediaAutoplay: true,     // проигрывать видео/GIF/кружки автоматически (false = постер + клик)
  bounds: null             // {x,y,width,height,maximized}
}

// Диагностика для разбора платформенных проблем (MAX_ELECTRON_DIAG=1):
// пишет события трея/счётчика в ~/.cache/max-electron/diag.log.
function diagLog (event, data) {
  if (!process.env.MAX_ELECTRON_DIAG) return
  try {
    const dir = join(app.getPath('home'), '.cache', 'max-electron')
    fs.mkdirSync(dir, { recursive: true })
    fs.appendFileSync(join(dir, 'diag.log'), JSON.stringify(Object.assign({ t: new Date().toISOString(), event }, data || {})) + '\n')
  } catch (_) {}
}

function loadConfig () {
  let config
  try {
    config = Object.assign({}, DEFAULTS, JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')))
  } catch (e) {
    config = Object.assign({}, DEFAULTS)
  }
  config.theme = normalizeTheme(config.theme)
  config.openChatShortcut = config.openChatShortcut !== false
  config.openChatFullscreen = config.openChatFullscreen === true
  config.hiddenSenders = normalizeHiddenSenders(config.hiddenSenders)
  config.hideSelectedSenders = config.hideSelectedSenders !== false
  config.cacheLimitMB = normalizeCacheLimitMB(config.cacheLimitMB)
  config.mediaAutoplay = config.mediaAutoplay !== false
  return config
}

function saveConfig () {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true })
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(state.config, null, 2))
  } catch (e) { /* конфиг не критичен */ }
}

const state = {
  config: loadConfig(),
  win: null,
  tray: null,
  unread: 0,          // непрочитанные ЧАТЫ (из заголовка окна)
  unreadMessages: 0,  // непрочитанные СООБЩЕНИЯ (из DOM, сумма бейджей чатов)
  trayUnreadIcon1x: '',  // отрисованная рендером иконка трея с цифрой (1x)
  trayUnreadIcon2x: '',  // то же 2x
  pageReady: false,      // страница отрисована (ready-to-show)
  wantShow: false,       // просили показать окно до готовности страницы
  forceQuit: false
}

// Лимит HTTP-кэша Chromium. Переключатель обязан быть добавлен ДО app.ready().
const DISK_CACHE_BYTES = cacheLimitBytes(state.config.cacheLimitMB)
if (DISK_CACHE_BYTES > 0) app.commandLine.appendSwitch('disk-cache-size', String(DISK_CACHE_BYTES))

// ---------------------------------------------------------------------------
// Единый экземпляр: второй запуск поднимает существующее окно
// ---------------------------------------------------------------------------
if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}
app.on('second-instance', () => showWindow())

// Windows: отдельный AppUserModelID нужен для тостов и группировки в панели задач.
// Без него уведомления приходят от generic Electron и не связываются с нашим exe.
if (process.platform === 'win32') app.setAppUserModelId('ru.kosmik2001.max-desktop')

// ---------------------------------------------------------------------------
// Иконки
// ---------------------------------------------------------------------------
const ICONS = {
  app: join(__dirname, 'assets', 'icon.png'),
  tray: join(__dirname, 'assets', 'tray.png'),
  tray2x: join(__dirname, 'assets', 'tray@2x.png'),
  trayUnread: join(__dirname, 'assets', 'tray-unread.png'),
  trayUnread2x: join(__dirname, 'assets', 'tray-unread@2x.png'),
  overlay: join(__dirname, 'assets', 'badges', 'dot.png')
}

// ---------------------------------------------------------------------------
// Окно
// ---------------------------------------------------------------------------
function createWindow () {
  const b = state.config.bounds || { width: 1200, height: 800 }
  state.win = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height,
    minWidth: 420, minHeight: 400,
    title: APP_NAME,
    icon: ICONS.app,
    // Показываем окно только когда страница готова к отрисовке (ready-to-show):
    // иначе при холодном старте (после emerge, холодный кеш) окно появлялось
    // белым — страница ещё не успела отрисоваться, а фон #F4F6F9 почти белый.
    show: false,
    autoHideMenuBar: true,
    // --- CSD: собственный титлбар, не зависим от WM (Compiz/Emerald) ---
    // frame:false убирает нативную рамку полностью; полосу заголовка рисуем
    // сами (inject), контент страницы опускаем ниже через обёртку.
    // titleBarOverlay НЕ используем: он рисует кнопки ПОВЕРХ контента,
    // а web.max.ru имеет собственную шапку на всю ширину — получался
    // «инородный кусок внутри окна».
    // macOS: нативные «светофоры» (hiddenInset) поверх нашей же полосы;
    // свои кнопки окна на mac не рисуем (см. TB_JS/IS_MAC).
    ...(IS_MAC
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 13 } }
      : { frame: false }),
    backgroundColor: '#F4F6F9',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: join(__dirname, 'preload.js'),
      spellcheck: true
    }
  })

  // Показ окна: только после готовности страницы к отрисовке. ready-to-show
  // может прийти и после того, как пользователь уже попросил показать окно
  // (клик по трею/уведомлению) — тогда запоминаем намерение и показываем
  // сразу по готовности. startMinimized по-прежнему оставляет окно скрытым.
  let pageReady = false
  let wantShow = false
  state.win.once('ready-to-show', () => {
    pageReady = true
    state.pageReady = true
    state.wantShow = wantShow
    if (wantShow || !state.config.startMinimized) {
      state.win.show()
      if (state.win.isMinimized()) state.win.restore()
      state.win.focus()
    }
  })
  state.win.on('closed', () => { pageReady = false; wantShow = false; state.pageReady = false; state.wantShow = false })

  // Restore the selected theme on each document load. This is independent of
  // the titlebar injection and avoids changing MAX's other local preferences.
  state.win.webContents.on('did-finish-load', () => {
    if (!isTrusted(state.win.webContents.getURL())) return
    state.win.webContents.executeJavaScript(themeStorageScript(state.config.theme), false).catch((e) => {
      console.error('[max-electron] restore theme:', e && e.message)
    })
  })

  // Инъекция титлбара: на dom-ready и на каждом finish-load (SPA-переходы,
  // reload). Функция идемпотентна — повторный вызов ничего не дублирует.
  const inject = () => injectTitlebar(state.win)
  state.win.webContents.on('dom-ready', inject)
  state.win.webContents.on('did-finish-load', inject)
  state.win.webContents.on('render-process-gone', (e, d) => {
    console.error('[max-electron] renderer gone:', d && d.reason)
  })

  if (state.config.bounds && state.config.bounds.maximized) {
    state.win.maximize()
  }

  // Внешние ссылки — в браузер, не в новое окно Electron.
  state.win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })

  // Запрет навигации на чужие домены (только *.max.ru / *.vk.ru / *.vk.com).
  state.win.webContents.on('will-navigate', (e, url) => {
    if (!isTrusted(url)) {
      e.preventDefault()
      shell.openExternal(url)
    }
  })

  state.win.loadURL(WEB_URL, { userAgent: USER_AGENT })

  // Запоминание геометрии
  const remember = () => {
    if (!state.win || !state.win.isVisible()) return
    const bb = state.win.getBounds()
    state.config.bounds = Object.assign(bb, { maximized: state.win.isMaximized() })
    saveConfig()
  }
  state.win.on('moved', remember)
  state.win.on('resized', remember)
  state.win.on('maximize', () => { remember(); tbMaximized(true) })
  state.win.on('unmaximize', () => { remember(); tbMaximized(false) })

  // Закрытие -> трей (иначе настоящий выход из меню трея)
  state.win.on('close', (e) => {
    if (!state.forceQuit && state.config.closeToTray && state.tray) {
      e.preventDefault()
      state.win.hide()
    }
  })

  state.win.on('page-title-updated', (e, title) => onTitle(title))
  state.win.on('focus', () => { state.win.flashFrame(false) })
  state.win.on('show', () => { state.win.focus(); state.win.flashFrame(false) })
}

function isTrusted (url) {
  try {
    const h = new URL(url).hostname
    return ['max.ru', 'web.max.ru'].includes(h) || h.endsWith('.max.ru') ||
           h.endsWith('.vk.ru') || h.endsWith('.vk.com') || h === 'vk.com'
  } catch (e) { return false }
}

// ---------------------------------------------------------------------------
// Собственный титлбар (CSD)
//
// Полоса 38px зафиксирована сверху, контент страницы переносится в обёртку
// под неё. Обёртка нужна вместо padding на html/body: web.max.ru использует
// height:100vh на корневом контейнере, и padding сдвинул бы контент, но
// оставил бы 38px мёртвой зоны снизу. Перенос детей body в fixed-обёртку с
// height:100% !important корректно гасит 100vh.
// ---------------------------------------------------------------------------
const TB_HEIGHT = 38

const TB_CSS = `
#max-shell-titlebar {
  position: fixed !important; top: 0 !important; left: 0 !important; right: 0 !important;
  height: ${TB_HEIGHT}px !important; z-index: 2147483647 !important;
  display: flex !important; align-items: center !important; justify-content: space-between !important;
  background: #F4F6F9 !important; color: #1B2430 !important;
  border-bottom: 1px solid #DCE1E8 !important;
  font: 500 13px/1 -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif !important;
  user-select: none !important; -webkit-user-select: none !important;
  -webkit-app-region: drag !important; app-region: drag !important;
}
#max-shell-title { display: flex !important; align-items: center !important; gap: 8px !important; padding-left: ${IS_MAC ? '84px' : '10px'} !important; }
#max-shell-dot { ${IS_MAC ? 'display: none !important;' : ''} width: 10px !important; height: 10px !important; border-radius: 50% !important; background: #2C7BE5 !important; }
#max-shell-badge {
  display: none !important; min-width: 18px !important; height: 18px !important; padding: 0 5px !important;
  border-radius: 9px !important; background: #DD2C00 !important; color: #fff !important;
  font-size: 11px !important; align-items: center !important; justify-content: center !important;
}
#max-shell-badge.on { display: inline-flex !important; }
#max-shell-actions { display: flex !important; height: 100% !important; -webkit-app-region: no-drag !important; app-region: no-drag !important; }
#max-shell-actions button {
  all: unset !important; box-sizing: border-box !important;
  width: 46px !important; height: 100% !important; display: flex !important;
  align-items: center !important; justify-content: center !important;
  color: #3A4656 !important; cursor: default !important;
  border-left: 1px solid transparent !important;
}
#max-shell-actions button:hover { background: #E2E7EE !important; color: #0E141B !important; }
#max-shell-actions button:active { background: #D3DAE3 !important; }
#max-shell-close:hover { background: #E8503C !important; color: #fff !important; border-left-color: #E8503C !important; }
#max-shell-actions svg { width: 14px !important; height: 14px !important; display: block !important; stroke: currentColor !important; stroke-width: 1.4 !important; fill: none !important; }
/* Группа «прокрутка чата вверх/вниз» — уже кнопок окна, стек вертикально:
   стрелка вверх над стрелкой вниз, как спиннер. Работает через инжект
   chat-scroller.js (window.__maxShellScroll), не через preload-API. */
#max-shell-scroll {
  display: flex !important; flex-direction: column !important; height: 100% !important;
  -webkit-app-region: no-drag !important; app-region: no-drag !important;
}
#max-shell-scroll button {
  width: 30px !important; height: auto !important; flex: 1 1 50% !important;
  /* no-drag наследуется по эффективному значению предков, но дублируем здесь:
     если кнопка попадёт под drag-область, WM съест нажатие на себя и клик до
     рендера не дойдёт вовсе — ровно тот симптом, что чинится этим релизом. */
  -webkit-app-region: no-drag !important; app-region: no-drag !important;
}
#max-shell-scroll svg { width: 11px !important; height: 11px !important; }
#max-shell-scroll.off { opacity: .35 !important; }
#max-shell-content {
  position: fixed !important; top: ${TB_HEIGHT}px !important; left: 0 !important; right: 0 !important; bottom: 0 !important;
  overflow: hidden !important;
}
#max-shell-content > * { height: 100% !important; }
/* ФИКС «утопающего» поля ввода. Страница держит height:100vh на layout-цепочке
   (container → app → main → content), а наша обёртка на 38px ниже (титлбар):
   низ (composer) уезжал за край и обрезался. Сжимаем layout до высоты обёртки.
   Запас 4px даём ТОЛЬКО правой панели (.main) — иначе зазор вылезал бы снизу
   в списке чатов (.aside), который должен доходить до низа окна.
   Селекторы СТРУКТУРНЫЕ (без svelte-хэшей) — переживают пересборку клиента;
   .layer/.openedChat/.calls уникальны по классу.
   Проверено на живом DOM (CDP): aside bottom == innerHeight (без зазора),
   composer bottom == innerHeight - 4 (поле ввода в кадре). */
#max-shell-content > #app > .container,
#max-shell-content .container > .app,
#max-shell-content .app > .navigation,
#max-shell-content .app > .aside,
#max-shell-content .main > .content:first-child,
#max-shell-content .layer,
#max-shell-content .openedChat { height: 100% !important; max-height: 100% !important; }
/* Экран звонка — position:fixed; inset:0 (.calls.svelte-…). Он растягивается
   на всё окно и верхние кнопки («Добавить в звонок», развернуть) заходят под
   наш 38px титлбар. Сдвигаем слой вниз ровно на высоту титлбара; top+bottom
   задают высоту, поэтому height:auto, иначе 100% вытолкнет нижнюю панель
   звонка за край. (Глобальный transform на обёртке не используем: он сдвинул
   бы все position:fixed меню/попапы, координаты которых считаются от
   вьюпорта.) */
#max-shell-content .calls { top: ${TB_HEIGHT}px !important; height: auto !important; max-height: none !important; }
/* В полноэкранном звонке .container (95vh/100vh) центрируется внутри .calls,
   который стал ниже на высоту титлбара. Если его высота в vh/100vh больше
   доступной области, низ (панель с микрофоном/камерой/трубкой) обрезается.
   Клампим по высоте слоя звонка. */
#max-shell-content .calls .container { max-height: 100% !important; }
#max-shell-content .app > .main { height: calc(100% - 4px) !important; max-height: calc(100% - 4px) !important; }
/* В светлой теме --background-secondary (#f5f7fa) почти совпадает с белым
   фоном меню — hover есть, но практически невидим. Используем заметный,
   но мягкий синий wash; одинаково применяем к мыши и keyboard-active. */
.actionsMenu .actionsMenuItem:not(:disabled):hover,
.actionsMenu .actionsMenuItem--active:not(:disabled) {
  background-color: rgba(0, 122, 255, .18) !important;
  transition: none !important;
}
`

// Инъекция выполняется в главном мире страницы (executeJavaScript), поэтому
// работает даже при contextIsolation: детям body придаётся обёртка, вешается
// MutationObserver на случай портальных модалок, кнопки wired на preload-API.
const TB_WIN_BUTTONS = IS_MAC ? '' :
      '<button id="max-shell-min" title="\u0421\u0432\u0435\u0440\u043D\u0443\u0442\u044C"><svg viewBox="0 0 14 14"><path d="M2 7h10"/></svg></button>' +
      '<button id="max-shell-max" title="\u0420\u0430\u0437\u0432\u0435\u0440\u043d\u0443\u0442\u044c"><svg viewBox="0 0 14 14"><rect x="2.5" y="2.5" width="9" height="9" rx="1"/></svg></button>' +
      '<button id="max-shell-close" title="\u0417\u0430\u043a\u0440\u044b\u0442\u044c"><svg viewBox="0 0 14 14"><path d="M3 3l8 8M11 3l-8 8"/></svg></button>'

const TB_JS = `(async () => {
  if (document.getElementById('max-shell-titlebar')) return 'exists'
  if (!document.body) return 'no-body'

  // 1. переносим весь контент body в фиксированную обёртку под титлбар
  let wrap = document.getElementById('max-shell-content')
  if (!wrap) {
    wrap = document.createElement('div')
    wrap.id = 'max-shell-content'
    while (document.body.firstChild) wrap.appendChild(document.body.firstChild)
    document.body.appendChild(wrap)
  }

  // 2. титлбар (вне обёртки, поверх всего)
  const tb = document.createElement('div')
  tb.id = 'max-shell-titlebar'
  tb.innerHTML =
    '<div id="max-shell-title"><span id="max-shell-dot"></span><span>MAX</span><span id="max-shell-badge"></span></div>' +
    '<div id="max-shell-actions">' +
      '<div id="max-shell-scroll">' +
        '<button id="max-shell-scroll-up" title="\u041F\u0440\u043E\u043A\u0440\u0443\u0442\u0438\u0442\u044C \u0447\u0430\u0442 \u043D\u0430 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0435 \u0432\u0432\u0435\u0440\u0445"><svg viewBox="0 0 14 14"><path d="M3.5 8.5L7 5l3.5 3.5"/></svg></button>' +
        '<button id="max-shell-scroll-down" title="\u041F\u0440\u043E\u043A\u0440\u0443\u0442\u0438\u0442\u044C \u0447\u0430\u0442 \u043D\u0430 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u0435 \u0432\u043D\u0438\u0437"><svg viewBox="0 0 14 14"><path d="M3.5 5.5L7 9l3.5-3.5"/></svg></button>' +
      '</div>' +
      '${TB_WIN_BUTTONS}' +
    '</div>'
  document.body.appendChild(tb)

  // 3. кнопки -> preload API (window.maxShell)
  const S = window.maxShell
  const bind = (id, fn) => { const el = document.getElementById(id); if (el && S) el.addEventListener('click', fn) }
  bind('max-shell-min', () => S.minimize())
  bind('max-shell-max', () => S.toggleMaximize())
  bind('max-shell-close', () => S.close())
  // Кнопки прокрутки чата: идут не через preload, а напрямую в инжект
  // chat-scroller.js (тот же главный мир). Поэтому не требуют S (maxShell)
  // и вешаются отдельными слушателями.
  // Делегирование на всю полосу: навешивать слушатель на конкретную кнопку
  // нельзя — титлбар перерисовывается (setMaxGlyph меняет innerHTML), и
  // привязка к узлу тихо теряется. closest() переживает замену узлов.
  tb.addEventListener('click', (e) => {
    const b = e.target && e.target.closest && e.target.closest('#max-shell-scroll-up, #max-shell-scroll-down')
    if (!b || !window.__maxShellScroll) return
    window.__maxShellScroll.click(b.id === 'max-shell-scroll-up' ? -1 : 1)
  })
  // Приглушаем группу, когда нет открытого списка сообщений (нет чата,
  // загрузка, экран настроек) — иначе кнопки выглядят живыми, а мёртвые.
  setInterval(() => {
    const g = document.getElementById('max-shell-scroll')
    const A = window.__maxShellScroll
    if (g) g.classList.toggle('off', !(A && A.available()))
  }, 1000)
  if (${IS_MAC ? 'false' : 'true'}) tb.addEventListener('dblclick', (e) => { if (!e.target.closest('#max-shell-actions') && S) S.toggleMaximize() })
  const setMaxGlyph = (max) => {
    const b = document.getElementById('max-shell-max')
    if (!b) return
    b.innerHTML = max
      ? '<svg viewBox="0 0 14 14"><rect x="2" y="4.5" width="7.5" height="7.5" rx="1"/><path d="M4.5 4.5v-2h7.5v7.5h-2"/></svg>'
      : '<svg viewBox="0 0 14 14"><rect x="2.5" y="2.5" width="9" height="9" rx="1"/></svg>'
    b.title = max ? '\u0412\u043e\u0441\u0441\u0442\u0430\u043d\u043e\u0432\u0438\u0442\u044c' : '\u0420\u0430\u0437\u0432\u0435\u0440\u043d\u0443\u0442\u044c'
  }
  if (S && S.onMaximizeChanged) S.onMaximizeChanged(setMaxGlyph)
  if (S && S.isMaximized) S.isMaximized().then(setMaxGlyph).catch(() => {})

  // 4. портальные вставки (модалки, прикрепляемые к body) держим под титлбаром
  new MutationObserver((muts) => {
    for (const m of muts) for (const n of m.addedNodes) {
      if (n.nodeType === 1 && n.id !== 'max-shell-titlebar' && n.parentElement === document.body) wrap.appendChild(n)
    }
  }).observe(document.body, { childList: true })

  return 'ok'
})()`

function injectTitlebar (win) {
  if (!win || win.isDestroyed()) return
  const wc = win.webContents
  wc.executeJavaScript(openChatDevtoolsScript(state.config.openChatShortcut), false)
    .then((result) => console.info('[max-electron] Alt+W handler:', result))
    .catch((e) => console.error('[max-electron] inject Alt+W handler:', e && e.message))
  Promise.resolve()
    .then(() => wc.insertCSS(TB_CSS))
    .then(() => wc.executeJavaScript(TB_JS, false))
    .then(() => wc.executeJavaScript(senderFilterScript(state.config.hiddenSenders, state.config.hideSelectedSenders), false))
    .then((r) => { if (r === 'no-body') setTimeout(() => injectTitlebar(win), 150) })
    .catch((e) => console.error('[max-electron] inject titlebar/filter:', e && e.message))

  // Разовый снимок разметки чата для подбора селекторов фильтра. Пишется в
  // ~/.cache/max-electron/dom-probe.json (структура, а не текст сообщений).
  const runDomProbe = () => {
    if (win.isDestroyed() || !isTrusted(wc.getURL())) return
    wc.executeJavaScript(domProbeScript(), false).then((json) => {
      if (!json) return
      const dir = join(app.getPath('home'), '.cache', 'max-electron')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(join(dir, 'dom-probe.json'), String(json))
    }).catch(() => {})
  }
  setTimeout(runDomProbe, 5000)
  setTimeout(runDomProbe, 20000)

  // --- Счётчик непрочитанных СООБЩЕНИЙ: инжект watcher'а в страницу ---
  injectUnreadWatcher(win)

  // --- Прокрутка чата: PageUp/PageDown + кнопки титлбара ---
  injectChatScroller(win)

  // --- Дедупликация системных уведомлений ---
  injectNotifDedupe(win)

  // --- Видео/GIF/кружки: постер + клик (когда автоплей выключен) ---
  injectMediaGuard(win)
}

// Инжект media-guard.js: блокирует автозагрузку/автопроигрывание <video>
// (обычные видео, GIF, кружки) до клика пользователя.
function injectMediaGuard (win) {
  if (!win || win.isDestroyed()) return
  const wc = win.webContents
  let src
  try {
    src = fs.readFileSync(join(__dirname, 'assets', 'media-guard.js'), 'utf8')
  } catch (e) {
    console.error('[max-electron] read media-guard.js:', e && e.message)
    return
  }
  const auto = state.config.mediaAutoplay !== false
  Promise.resolve()
    .then(() => wc.executeJavaScript(`window.__MAX_MEDIA_AUTOPLAY__ = ${auto ? 'true' : 'false'}; true`, false))
    .then(() => wc.executeJavaScript(src, false))
    .catch((e) => console.error('[max-electron] inject media guard:', e && e.message))
}

// Инжект notif-dedupe.js: перехватывает Notification и подавляет точные повторы
// в окне 60 сек.
function injectNotifDedupe (win) {
  if (!win || win.isDestroyed()) return
  const wc = win.webContents
  let src
  try {
    src = fs.readFileSync(join(__dirname, 'assets', 'notif-dedupe.js'), 'utf8')
  } catch (e) {
    console.error('[max-electron] read notif-dedupe.js:', e && e.message)
    return
  }
  Promise.resolve()
    .then(() => wc.executeJavaScript(src, false))
    .catch((e) => console.error('[max-electron] inject notif dedupe:', e && e.message))
}

// Инжект chat-scroller.js: отдельный файл (как unread-watcher.js), читается с
// диска при каждом dom-ready/did-finish-load — идемпотентен по флагу
// window.__maxShellScroller.
function injectChatScroller (win) {
  if (!win || win.isDestroyed()) return
  const wc = win.webContents
  let src
  try {
    src = fs.readFileSync(join(__dirname, 'assets', 'chat-scroller.js'), 'utf8')
  } catch (e) {
    console.error('[max-electron] read chat-scroller.js:', e && e.message)
    return
  }
  Promise.resolve()
    .then(() => wc.executeJavaScript(src, false))
    .catch((e) => console.error('[max-electron] inject chat scroller:', e && e.message))
}

// Базовые иконки трея как dataURL — их рисует рендер-процесс (canvas) поверх
// с красным бейджем и числом сообщений, затем отдаёт готовый dataURL обратно.
function trayBaseDataURLs () {
  const one = () => {
    const img = nativeImage.createFromPath(ICONS.tray)
    return img.isEmpty() ? '' : img.toDataURL()
  }
  const two = () => {
    const img = nativeImage.createFromPath(ICONS.tray2x)
    return img.isEmpty() ? '' : img.toDataURL()
  }
  // Windows рисует иконку трея 16x16 (32x32 при HiDPI), а не 24x24, как
  // панель MATE: с 24-пиксельной картинкой бейдж с цифрой после даунскейла
  // превращался в красное пятно без читаемого числа. Поэтому рендер получает
  // те размеры, которые реально нужны платформе.
  if (process.platform === 'win32') return { 16: one(), 32: two() }
  return { 24: one(), 48: two() }
}

function injectUnreadWatcher (win) {
  if (!win || win.isDestroyed()) return
  const wc = win.webContents
  const src = fs.readFileSync(join(__dirname, 'assets', 'unread-watcher.js'), 'utf8')
  const base = JSON.stringify(trayBaseDataURLs())
  const boot = `window.__MAX_TRAY_BASE__ = ${base}; true`
  Promise.resolve()
    .then(() => wc.executeJavaScript(boot, false))
    .then(() => wc.executeJavaScript(src, false))
    .then((r) => { if (r === 'no-body') setTimeout(() => injectUnreadWatcher(win), 150) })
    .catch((e) => console.error('[max-electron] inject unread watcher:', e && e.message))
}

// Обновление счётчика в титлбаре (вызывается из updateBadge)
function setTbBadge (count) {
  if (!state.win || state.win.isDestroyed()) return
  state.win.webContents.executeJavaScript(`(() => {
    const b = document.getElementById('max-shell-badge')
    if (!b) return
    b.textContent = ${JSON.stringify(String(count))}
    b.classList.toggle('on', ${count > 0})
  })()`, false).catch(() => {})
}

// Синхронизация иконки кнопки «развернуть» с реальным состоянием окна
function tbMaximized (max) {
  if (!state.win || state.win.isDestroyed()) return
  state.win.webContents.send('shell:maximize-changed', max)
}

// IPC для кнопок титлбара плюс узкое действие открытия текущего MAX-чата.
function setupTitlebarIpc () {
  ipcMain.on('shell:minimize', () => { if (state.win) state.win.minimize() })
  ipcMain.on('shell:toggle-maximize', () => {
    if (!state.win) return
    if (state.win.isMaximized()) state.win.unmaximize()
    else state.win.maximize()
  })
  ipcMain.on('shell:close', () => { if (state.win) state.win.close() })
  ipcMain.handle('shell:is-maximized', () => !!(state.win && state.win.isMaximized()))
  ipcMain.on('shell:unread-messages', (_e, p) => onUnreadMessages(p))
  ipcMain.on('shell:show', () => showWindow())
  ipcMain.on('shell:open-chat', (event, url, title) => {
    // Не принимать вызовы от посторонней страницы или отдельного popup.
    if (!state.win || event.sender !== state.win.webContents || !isTrusted(event.sender.getURL())) return
    const target = chatUrlFrom(url)
    if (!target) return
    openChatWindow(target, title)
  })
}

function openChatWindow (url, title) {
  const bounds = state.win && !state.win.isDestroyed() ? state.win.getBounds() : { width: 1100, height: 800 }
  const chat = new BrowserWindow({
    width: state.config.openChatFullscreen ? undefined : Math.max(640, bounds.width),
    height: state.config.openChatFullscreen ? undefined : Math.max(480, bounds.height),
    minWidth: 480, minHeight: 400,
    fullscreen: state.config.openChatFullscreen,
    title: `${APP_NAME} — ${title || 'чат'}`,
    icon: ICONS.app, show: false, autoHideMenuBar: true, frame: true,
    backgroundColor: '#F4F6F9',
    webPreferences: {
      nodeIntegration: false, contextIsolation: true, sandbox: true,
      preload: join(__dirname, 'preload.js'), spellcheck: true
    }
  })
  if (process.platform === 'linux' || process.platform === 'win32') chat.setMenu(null)
  chat.webContents.on('before-input-event', (event, input) => {
    const handled = handlePopoutFullscreenKey(chat, event, input)
    if (input.key === 'F11' && !input.alt && !input.control && !input.meta) {
      console.info('[max-electron] F11 event:', JSON.stringify(input), 'fullscreen=', chat.isFullScreen(), 'handled=', handled)
    }
  })
  const setChatWindowRole = () => {
    if (process.platform !== 'linux' || chat.isDestroyed()) return false
    try {
      const nativeHandle = chat.getNativeWindowHandle()
      const roleArgs = x11WindowRoleArgs(process.platform, nativeHandle)
      console.info('[max-electron] chat-role attempt:', 'x11Env=', Boolean(x11Env), 'xid=', roleArgs && roleArgs[2])
      return setChatPopoutRole(process.platform, nativeHandle, (file, args) => {
        if (!x11Env) throw new Error('X11 DISPLAY/XAUTHORITY unavailable for xprop')
        require('child_process').execFileSync(file, args, {
          stdio: 'ignore',
          env: { ...process.env, ...x11Env }
        })
      })
    } catch (e) {
      console.error('[max-electron] set pop-out window role:', e && e.message)
      return false
    }
  }
  const installChatView = () => {
    if (chat.isDestroyed() || !isTrusted(chat.webContents.getURL())) return
    chat.webContents.executeJavaScript(chatPopoutScript(state.config.theme), false)
      .then(() => chat.webContents.executeJavaScript(senderFilterScript(state.config.hiddenSenders, state.config.hideSelectedSenders), false))
      .then(() => injectMediaGuard(chat))
      .catch((e) => {
        console.error('[max-electron] inject chat-only view/filter:', e && e.message)
      })
  }
  chat.webContents.on('will-navigate', (event, nextUrl) => {
    if (!isTrusted(nextUrl)) { event.preventDefault(); shell.openExternal(nextUrl) }
  })
  chat.webContents.setWindowOpenHandler(({ url: popupUrl }) => {
    if (isTrusted(popupUrl)) shell.openExternal(popupUrl)
    return { action: 'deny' }
  })
  chat.webContents.on('dom-ready', installChatView)
  chat.webContents.on('did-finish-load', installChatView)
  let roleStop = () => {}
  chat.once('ready-to-show', () => {
    chat.show()
    chat.focus()
    if (process.platform === 'linux') {
      roleStop = applyChatPopoutRoleWithRetries({
        setRole: setChatWindowRole,
        isReady: () => {
          if (!x11Env || chat.isDestroyed()) return false
          try {
            const roleArgs = x11WindowRoleArgs(process.platform, chat.getNativeWindowHandle())
            const readProperty = (windowId, property) => {
              const line = require('child_process').execFileSync('xprop', ['-id', windowId, property], {
                encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
                env: { ...process.env, ...x11Env }
              }).trim()
              const match = /=\s*(.*)$/.exec(line)
              return match ? match[1] : null
            }
            return Boolean(roleArgs && chatPopoutDecorationReady(roleArgs[2], process.pid, readProperty))
          } catch (e) {
            console.error('[max-electron] verify pop-out frame:', e && e.message)
            return false
          }
        },
        delayForAttempt: attempt => Math.min(1000, attempt <= 1 ? 100 : 250 * 2 ** (attempt - 2))
      })
    } else {
      setImmediate(setChatWindowRole)
    }
  })
  chat.once('closed', () => roleStop())
  chat.loadURL(url, { userAgent: USER_AGENT })
  return chat
}

// Приём числа непрочитанных сообщений от watcher'а в странице
function onUnreadMessages (p) {
  if (!p || typeof p.n !== 'number') return
  if (p.icon1x) state.trayUnreadIcon1x = p.icon1x
  if (p.icon2x) state.trayUnreadIcon2x = p.icon2x
  diagLog('unread', { n: p.n, icon1x: (p.icon1x || '').length, icon2x: (p.icon2x || '').length, same: p.n === state.unreadMessages })
  if (p.n === state.unreadMessages) return
  state.unreadMessages = p.n
  updateTrayIcon()
}

function showWindow () {
  if (!state.win) return
  // Страница ещё не готова (холодный старт) — запоминаем намерение показать,
  // окно покажет обработчик ready-to-show. Иначе был бы белый кадр.
  if (!state.pageReady) { state.wantShow = true; return }
  if (!state.win.isVisible()) state.win.show()
  if (state.win.isMinimized()) state.win.restore()
  state.win.focus()
  state.win.flashFrame(false)
}

// ---------------------------------------------------------------------------
// Непрочитанные: web.max.ru считает их в ЗАГОЛОВКЕ ОКНА, и формат — НЕ
// whatsapp-овский «(N)», а «2 непрочитанных чата» / «1 непрочитанный чат» /
// «5 непрочитанных сообщений» (проверено на живом окне). Старый парсер
// /\((\d+)\)/ давал 0 всегда -> ни бейджа, ни красной точки на иконке трея.
// Ловим оба формата. Отсюда: оверлей на иконке в таскбаре, мигание рамки,
// смена иконки трея (tray-unread.png), счётчик в тултипе.
// ---------------------------------------------------------------------------
function parseUnread (title) {
  let m = /\((\d+)\)/.exec(title)
  if (m) return parseInt(m[1], 10)
  m = /(\d+)\s+непрочитанн/i.exec(title)
  return m ? parseInt(m[1], 10) : 0
}

function onTitle (title) {
  const count = parseUnread(title)
  if (count === state.unread) return
  state.unread = count
  updateBadge()
  updateTrayIcon()
}

function updateBadge () {
  if (!state.win) return
  setTbBadge(state.unread)
  if (state.unread > 0) {
    const badge = nativeImage.createFromPath(ICONS.overlay)
    state.win.setOverlayIcon(badge, `Непрочитанных: ${state.unread}`)
    if (!state.win.isFocused() && !state.config.quietMode) {
      state.win.flashFrame(true)
    }
  } else {
    state.win.setOverlayIcon(null, '')
    state.win.flashFrame(false)
  }
  app.setBadgeCount(state.unread)  // счётчик в доке/панели (где поддерживается)
}

function updateTrayIcon () {
  diagLog('tray', { tray: !!state.tray, unread: state.unreadMessages, has1x: !!state.trayUnreadIcon1x, len1x: (state.trayUnreadIcon1x || '').length, len2x: (state.trayUnreadIcon2x || '').length, scale: require('electron').screen.getPrimaryDisplay().scaleFactor })
  if (!state.tray) return
  if (IS_MAC) {
    const img = nativeImage.createFromPath(ICONS.tray)
    img.setTemplateImage(true)
    state.tray.setImage(img)
    state.tray.setTitle(state.unreadMessages > 0 ? String(state.unreadMessages) : '')
    state.tray.setToolTip(state.unreadMessages > 0 ? `${APP_NAME} — ${state.unreadMessages} новых сообщений` : APP_NAME)
    return
  }
  if (state.unreadMessages > 0) {
    // цифра сообщений отрисована рендером (canvas) — берём готовую иконку
    const d = state.trayUnreadIcon1x
    if (d) {
      const img = nativeImage.createFromDataURL(d)
      if (!img.isEmpty()) {
        const hd = state.trayUnreadIcon2x
        if (hd) {
          const img2 = nativeImage.createFromDataURL(hd)
          if (!img2.isEmpty()) img.addRepresentation({ scaleFactor: 2, dataURL: hd })
        }
        state.tray.setImage(img)
      } else {
        state.tray.setImage(ICONS.trayUnread)
      }
    } else {
      state.tray.setImage(ICONS.trayUnread)  // ещё не пришла цифра — точка
    }
    state.tray.setToolTip(`${APP_NAME} — ${state.unreadMessages} новых сообщений`)
  } else {
    state.tray.setImage(ICONS.tray)
    state.tray.setToolTip(APP_NAME)
  }
}

// ---------------------------------------------------------------------------
// Трей (SNI: Electron 44 использует собственную реализацию StatusIconLinuxDbus,
// libayatana-appindicator не требуется)
// ---------------------------------------------------------------------------
function createTray () {
  if (state.tray || !state.config.tray) return
  let trayImage = ICONS.tray
  if (IS_MAC) {
    // Menu bar на macOS: монохромная template-иконка (адаптируется к теме).
    // Счётчик рисуем текстом рядом (setTitle в updateTrayIcon).
    const img = nativeImage.createFromPath(ICONS.tray)
    img.setTemplateImage(true)
    trayImage = img
  }
  state.tray = new Tray(trayImage)
  diagLog('createTray', { bounds: state.tray.getBounds(), scale: require('electron').screen.getPrimaryDisplay().scaleFactor })
  state.tray.setContextMenu(buildTrayMenu())
  state.tray.setToolTip(APP_NAME)
  // Левый клик — показать/спрятать (правый — меню).
  // Критерий — ТОЛЬКО видимость. isFocused() здесь использовать нельзя:
  // когда клик приходит из overflow-попапа трея MATE, попап держит захват
  // seats (pointer+keyboard, как меню), и X доносит до нашего окна
  // FocusOut(NotifyGrab) ещё до нажатия — isFocused() гарантированно false.
  // Значит ветка hide() была мёртвым кодом: из скрытого трея окно только
  // переподнималось, но никогда не пряталось. То же самое для клика, когда
  // пользователь работает в другом окне. Соседние обёртки (WhatsApp, Viber)
  // считают toggle по isVisible() — держим ту же семантику.
  // На macOS меню открывается кликом по иконке в menu bar; toggle окна по
  // клику там не нужен и мешал бы меню.
  if (!IS_MAC) state.tray.on('click', () => {
    const w = state.win
    if (!w) return
    // свернутое окно — не «спрятать», а «восстановить»: на Linux свёрнутое
    // окно может оставаться isVisible(), так что проверяем оба признака
    if (w.isVisible() && !w.isMinimized()) w.hide()
    else showWindow()
  })
  updateTrayIcon()
}

function destroyTray () {
  if (!state.tray) return
  state.tray.destroy()
  state.tray = null
}

function settingsSubmenu () {
  const c = state.config
  const themeChoices = [
    ['system', 'Системная'],
    ['light', 'Светлая'],
    ['dark', 'Тёмная']
  ].map(([value, label]) => ({
    label,
    type: 'radio',
    checked: c.theme === value,
    click: () => setTheme(value)
  }))
  const cacheChoices = CACHE_LIMIT_CHOICES.map(({ mb, label }) => ({
    label,
    type: 'radio',
    checked: normalizeCacheLimitMB(c.cacheLimitMB) === mb,
    click: () => setCacheLimitMB(mb)
  }))
  return [
    { label: 'Тема', submenu: themeChoices },
    {
      label: 'Кэш',
      submenu: [
        ...cacheChoices,
        { type: 'separator' },
        { label: 'Очистить кэш сейчас', click: clearCacheNow },
        { label: 'Смена лимита — после перезапуска', enabled: false }
      ]
    },
    { type: 'separator' },
    {
      label: 'Открывать текущий чат отдельно (Alt+W)',
      type: 'checkbox',
      checked: c.openChatShortcut,
      click: (item) => setOpenChatShortcut(item.checked)
    },
    {
      label: 'Открывать отдельный чат на весь экран',
      type: 'checkbox',
      checked: c.openChatFullscreen,
      click: (item) => { c.openChatFullscreen = item.checked; saveConfig(); refreshMenus() }
    },
    {
      label: 'Скрывать выбранных отправителей',
      type: 'checkbox',
      checked: c.hideSelectedSenders,
      click: (item) => setHideSelectedSenders(item.checked)
    },
    {
      label: 'Проигрывать видео и GIF автоматически',
      type: 'checkbox',
      checked: c.mediaAutoplay !== false,
      click: (item) => setMediaAutoplay(item.checked)
    }
  ]
}

function refreshMenus () {
  buildAppMenu()
  if (state.tray) state.tray.setContextMenu(buildTrayMenu())
}

function setTheme (theme) {
  state.config.theme = normalizeTheme(theme)
  saveConfig()
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || !isTrusted(win.webContents.getURL())) continue
    win.webContents.executeJavaScript(themeStorageScript(state.config.theme), false).catch((e) => {
      console.error('[max-electron] apply theme:', e && e.message)
    })
  }
  refreshMenus()
}

function setOpenChatShortcut (enabled) {
  state.config.openChatShortcut = !!enabled
  saveConfig()
  if (state.win && !state.win.isDestroyed()) {
    state.win.webContents.executeJavaScript(openChatDevtoolsScript(state.config.openChatShortcut), false)
      .then((result) => console.info('[max-electron] Alt+W handler:', result))
      .catch((e) => console.error('[max-electron] update Alt+W handler:', e && e.message))
  }
  refreshMenus()
}

function setHideSelectedSenders (enabled) {
  state.config.hideSelectedSenders = !!enabled
  saveConfig()
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || !isTrusted(win.webContents.getURL())) continue
    win.webContents.executeJavaScript(senderFilterScript(state.config.hiddenSenders, state.config.hideSelectedSenders), false).catch((e) => {
      console.error('[max-electron] update sender filter:', e && e.message)
    })
  }
  refreshMenus()
}

function setMediaAutoplay (enabled) {
  state.config.mediaAutoplay = enabled !== false
  saveConfig()
  const flag = state.config.mediaAutoplay ? 'true' : 'false'
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || !isTrusted(win.webContents.getURL())) continue
    win.webContents.executeJavaScript(`window.__maxShellMedia ? window.__maxShellMedia.setAuto(${flag}) : 'no-script'`, false)
      .catch((e) => console.error('[max-electron] update media guard:', e && e.message))
  }
  refreshMenus()
}

function setCacheLimitMB (mb) {
  state.config.cacheLimitMB = normalizeCacheLimitMB(mb)
  saveConfig()
  refreshMenus()
}

function clearCacheNow () {
  session.defaultSession.clearCache()
    .then(() => { console.info('[max-electron] HTTP cache cleared') })
    .catch((e) => console.error('[max-electron] clear cache:', e && e.message))
}

function buildTrayMenu () {
  const c = state.config
  const item = (label, checked, fn) => new MenuItem({ label, type: 'checkbox', checked: !!checked, click: fn })
  return Menu.buildFromTemplate([
    new MenuItem({ label: 'Показать MAX', click: showWindow }),
    { type: 'separator' },
    { label: 'Настройки', submenu: settingsSubmenu() },
    { type: 'separator' },
    item('Иконка в трее', c.tray, (mi) => {
      c.tray = mi.checked; saveConfig()
      mi.checked ? createTray() : destroyTray()
    }),
    item('Сворачивать в трей при закрытии', c.closeToTray, (mi) => { c.closeToTray = mi.checked; saveConfig() }),
    item('Запускать свёрнутым', c.startMinimized, (mi) => { c.startMinimized = mi.checked; saveConfig() }),
    item('Уведомления', c.notifications, (mi) => { c.notifications = mi.checked; saveConfig() }),
    item('Тихий режим (без мигания)', c.quietMode, (mi) => { c.quietMode = mi.checked; saveConfig() }),
    { type: 'separator' },
    new MenuItem({ label: 'Обновить', click: () => { if (state.win) state.win.reload() } }),
    new MenuItem({ label: 'Выйти', click: quit })
  ])
}

function quit () {
  state.forceQuit = true
  app.quit()
}

// ---------------------------------------------------------------------------
// Меню приложения (минимум: правка/вид/окно)
// ---------------------------------------------------------------------------
function buildAppMenu () {
  const roles = (list) => list.map(role => ({ role }))
  const settingsItem = { label: 'Настройки', submenu: settingsSubmenu() }
  const editItem = { label: 'Правка', submenu: roles(['undo', 'redo', 'separator', 'cut', 'copy', 'paste', 'selectAll']) }
  const viewItem = { label: 'Вид', submenu: roles(['reload', 'forceReload', 'toggleDevTools', 'separator', 'resetZoom', 'zoomIn', 'zoomOut', 'separator', 'togglefullscreen']) }
  const windowItem = { label: 'Окно', submenu: roles(['minimize', 'zoom', 'close']) }
  // macOS: первым обязан идти appMenu (About/Hide/Quit, Cmd+Q); без него
  // стандартные Cmd-сочетания и меню приложения работают нештатно.
  const template = IS_MAC
    ? [ { role: 'appMenu' }, settingsItem, editItem, viewItem, windowItem ]
    : [
        { label: APP_NAME, submenu: [ { role: 'about' }, { role: 'separator' }, { role: 'quit' } ] },
        settingsItem, editItem, viewItem, windowItem
      ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// ---------------------------------------------------------------------------
// Разрешения: уведомления — да, остальное — по умолчанию
// ---------------------------------------------------------------------------
function permissionAllowed (permission, origin) {
  if (permission === 'notifications') return state.config.notifications
  // В MAX «скопировать ссылку» вызывает navigator.clipboard.writeText().
  // Electron 44 проверяет безопасную запись отдельным разрешением.
  // Разрешаем её только с доверенных MAX/VK-страниц; clipboard-read
  // остаётся запрещённым ниже.
  if (permission === 'media' || permission === 'fullscreen' || permission === 'clipboard-sanitized-write') {
    return isTrusted(origin || '')
  }
  return false
}

function setupPermissions () {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    callback(permissionAllowed(permission, details && details.requestingUrl))
  })
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    return permissionAllowed(permission, requestingOrigin)
  })
}

// ---------------------------------------------------------------------------
// Прокси (опционально; пустая строка = без прокси). ВНИМАНИЕ: в джейле
// прокси-переменные не наследуются — здесь только явная настройка из конфига.
// ---------------------------------------------------------------------------
function applyProxy () {
  const p = (state.config.proxy || '').trim()
  if (!p) {
    // По умолчанию — ПРЯМОЕ соединение. Критично: иначе Chromium наследует
    // HTTP(S)_PROXY/ALL_PROXY из окружения (на этой машине — xray
    // 127.0.0.1:10809). MAX — российский, неблокируемый мессенджер; пускать
    // его трафик через обход блокировок нельзя: это и утечка, и палево
    // самой инфраструктуры обхода.
    session.defaultSession.setProxy({ mode: 'direct' })
    return
  }
  const scheme = /^socks/i.test(p) ? 'socks5' : 'http'
  const rules = p.includes('://') ? p : `${scheme}://${p}`
  session.defaultSession.setProxy({ proxyRules: rules })
}

// ---------------------------------------------------------------------------
// Жизненный цикл
// ---------------------------------------------------------------------------
app.whenReady().then(() => {
  app.setName(APP_NAME)
  buildAppMenu()
  setupPermissions()
  setupTitlebarIpc()
  applyProxy()
  createWindow()
  createTray()

  app.on('activate', () => {           // macOS-совместимость
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
    else showWindow()
  })
})

app.on('window-all-closed', () => {
  // на Linux не выходим при закрытии окна — живём в трее.
  // на macOS приложение остаётся в Dock, пока не выбран Cmd+Q/«Выйти».
  if (process.platform === 'darwin') return
  if (process.platform !== 'linux' || !state.config.tray) quit()
})

app.on('before-quit', () => { state.forceQuit = true })
