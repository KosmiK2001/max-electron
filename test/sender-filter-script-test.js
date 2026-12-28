'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { senderFilterScript, senderFilterKey } = require('../app/features')

const HIDE_ATTR = '[max-electron-hide-sender]'

class FakeElement {
  constructor (tagName, document) {
    this.tagName = String(tagName).toUpperCase()
    this.ownerDocument = document
    this.children = []
    this.parentElement = null
    this.attributes = {}
    this.dataset = {}
    this.hidden = false
    this.style = {}
    this._text = ''
    this._className = ''
    this._id = ''
    this.listeners = {}
    this.classList = {
      contains: (name) => this._className.split(/\s+/).includes(name),
      add: (name) => { if (!this.classList.contains(name)) this.className = this._className ? `${this._className} ${name}` : name },
      remove: (name) => { this.className = this._className.split(/\s+/).filter(item => item && item !== name).join(' ') },
      toggle: (name, force) => {
        const add = force === undefined ? !this.classList.contains(name) : Boolean(force)
        if (add) this.classList.add(name)
        else this.classList.remove(name)
        return add
      }
    }
  }

  set className (value) { this._className = String(value || '') }
  get className () { return this._className }
  set id (value) { this._id = String(value); if (this.ownerDocument && this.ownerDocument.elements) this.ownerDocument.elements.set(this._id, this) }
  get id () { return this._id }
  set textContent (value) { this._text = String(value); this.children = [] }
  get textContent () { return this._text }
  setAttribute (name, value) { this.attributes[name] = String(value) }
  getAttribute (name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null }
  appendChild (child) {
    child.parentElement = this
    this.children.push(child)
    return child
  }

  append (...children) { for (const child of children) this.appendChild(child) }
  get firstElementChild () { return this.children[0] || null }
  insertBefore (node, reference) {
    const index = reference ? this.children.indexOf(reference) : -1
    node.parentElement = this
    if (index < 0) this.children.push(node)
    else this.children.splice(index, 0, node)
    return node
  }
  addEventListener (name, callback) { this.listeners[name] = callback }
  querySelector (selector) {
    if (/(author|name|title)/i.test(selector)) return this.header || null
    if (selector === '[data-author-color]') return this.header || null
    if (selector === '.authorAvatar') return this.avatar || null
    if (selector === '.authorAvatar img') return this.avatarImage || null
    if (selector === HIDE_ATTR) {
      const match = (node) => node.children.find(child => child.getAttribute('max-electron-hide-sender') !== null) ||
        node.children.map(match).find(Boolean)
      return match(this) || null
    }
    return null
  }

  querySelectorAll (selector) {
    const text = String(selector)
    if (text === 'img') return this.images || []
    if (/aria-label|title|alt/.test(text)) return this.avatar ? [this.avatar] : []
    return []
  }

  closest (selector) {
    if (selector === HIDE_ATTR) {
      let node = this
      while (node && node.getAttribute('max-electron-hide-sender') === null) node = node.parentElement
      return node || null
    }
    if (selector === '.messageWrapper') {
      let node = this
      while (node && !node.classList.contains('messageWrapper')) node = node.parentElement
      return node || null
    }
    if (String(selector).startsWith('#')) {
      const id = String(selector).slice(1)
      let node = this
      while (node && node.id !== id) node = node.parentElement
      return node || null
    }
    return null
  }
}

function messageBlock (name, avatarPath = '/avatars/bot-1') {
  const document = { elements: new Map() }
  const block = new FakeElement('div', document)
  block.className = 'messageWrapper messageWrapper--first'
  const header = new FakeElement('div', document)
  header.setAttribute('data-author-color', '2')
  header.textContent = name
  const avatar = new FakeElement('div', document)
  avatar.className = 'authorAvatar'
  avatar.setAttribute('aria-label', name)
  const image = new FakeElement('img', document)
  image.currentSrc = `https://i.oneme.ru${avatarPath}?token=rotating`
  block.images = [image]
  block.header = header
  block.avatar = avatar
  block.avatarImage = image
  block.appendChild(header)
  block.appendChild(avatar)
  return block
}

function createPage ({ blocks = [], stored = [] } = {}) {
  const document = {
    elements: new Map(),
    listeners: {},
    createElement (tag) { return new FakeElement(tag, document) },
    getElementById (id) { return document.elements.get(id) || null },
    querySelectorAll (selector) { return String(selector).startsWith('.messageWrapper') ? blocks : [] },
    addEventListener (name, callback) {
      if (!document.listeners[name]) document.listeners[name] = []
      document.listeners[name].push(callback)
    }
  }
  document.head = new FakeElement('head', document)
  document.body = new FakeElement('body', document)
  for (const block of blocks) document.body.appendChild(block)
  const store = new Map(stored)
  const localStorage = {
    getItem (key) { return store.has(key) ? store.get(key) : null },
    setItem (key, value) { store.set(key, String(value)) }
  }
  const context = {
    location: { origin: 'https://web.max.ru', href: 'https://web.max.ru/' },
    document,
    localStorage,
    window: {},
    URL,
    TextEncoder,
    Map,
    Array,
    JSON,
    String,
    MutationObserver: class {
      constructor (callback) { this.callback = callback; page.observer = this }
      observe () {}
    }
  }
  const dispatch = (name, event) => {
    for (const callback of document.listeners[name] || []) callback(event)
  }
  const page = { context, document, store, observer: null, dispatch }
  return page
}

function install (page, hidden = [], enabled = true) {
  return vm.runInNewContext(senderFilterScript(hidden, enabled), page.context)
}

test('sender filter script compiles and refuses untrusted origins', () => {
  assert.doesNotThrow(() => new Function(senderFilterScript([])))
  assert.equal(vm.runInNewContext(senderFilterScript([]), { location: { origin: 'https://evil.example' } }), 'untrusted-origin')
})

test('hiding a sender from its message works locally and survives a reload', () => {
  const block = messageBlock('Назойливый Бот')
  const page = createPage({ blocks: [block] })
  assert.equal(install(page), 'installed')
  const button = block.querySelector(HIDE_ATTR)
  assert.ok(button, 'message author should get a hide control')
  page.dispatch('click', { target: button, preventDefault () {}, stopPropagation () {} })
  assert.equal(block.classList.contains('max-electron-hidden-sender'), true)
  const saved = JSON.parse(page.store.get('__max_electron_hidden_senders_v1'))
  assert.equal(saved.length, 1)
  assert.equal(saved[0].label, 'Назойливый Бот')
  assert.equal(saved[0].key, senderFilterKey('Назойливый Бот', 'https://i.oneme.ru/avatars/bot-1'))

  const reloadedBlock = messageBlock('Назойливый Бот')
  const reloaded = createPage({ blocks: [reloadedBlock], stored: [...page.store] })
  install(reloaded)
  assert.equal(reloadedBlock.classList.contains('max-electron-hidden-sender'), true)
})

test('filter can be switched off and back on without losing the saved senders', () => {
  const key = senderFilterKey('Назойливый Бот', 'https://i.oneme.ru/avatars/bot-1')
  const stored = [['__max_electron_hidden_senders_v1', JSON.stringify([{ key, label: 'Назойливый Бот' }])]]
  const block = messageBlock('Назойливый Бот')
  const page = createPage({ blocks: [block], stored })
  install(page, [], false)
  assert.equal(block.classList.contains('max-electron-hidden-sender'), false)
  assert.equal(install(page, [], true), 'updated')
  assert.equal(block.classList.contains('max-electron-hidden-sender'), true)
  assert.equal(install(page, [], false), 'updated')
  assert.equal(block.classList.contains('max-electron-hidden-sender'), false)
  assert.equal(page.store.get('__max_electron_hidden_senders_v1').includes(key), true)
})

test('restoring a sender from the panel brings its messages back', () => {
  const key = senderFilterKey('Назойливый Бот', 'https://i.oneme.ru/avatars/bot-1')
  const stored = [['__max_electron_hidden_senders_v1', JSON.stringify([{ key, label: 'Назойливый Бот' }])]]
  const page = createPage({ blocks: [messageBlock('Назойливый Бот')], stored })
  install(page)
  const panel = page.document.getElementById('max-electron-senders-panel')
  assert.ok(panel, 'panel should be injected')
  const restoreButton = panel.children[1].children[1]
  assert.equal(restoreButton.textContent, 'Показать')
  assert.equal(restoreButton.getAttribute('data-sender-key'), key)
  panel.listeners.click({ target: restoreButton, preventDefault () {} })
  assert.deepEqual(JSON.parse(page.store.get('__max_electron_hidden_senders_v1')), [])
})

test('a click outside the panel closes the hidden-senders list', () => {
  const key = senderFilterKey('Назойливый Бот', 'https://i.oneme.ru/avatars/bot-1')
  const stored = [['__max_electron_hidden_senders_v1', JSON.stringify([{ key, label: 'Назойливый Бот' }])]]
  const page = createPage({ blocks: [messageBlock('Назойливый Бот')], stored })
  const actions = new FakeElement('div', page.document)
  actions.id = 'max-shell-actions'
  page.document.body.appendChild(actions)
  install(page)
  const toggle = page.document.getElementById('max-electron-senders-toggle')
  const panel = page.document.getElementById('max-electron-senders-panel')
  assert.equal(panel.hidden, true)

  toggle.listeners.click({ preventDefault () {}, stopPropagation () {} })
  assert.equal(panel.hidden, false)

  // клик по кнопке «Фильтр» панель не закрывает (обработчик сам её переключает)
  page.dispatch('click', { target: toggle })
  assert.equal(panel.hidden, false)

  // клик по самой панели (например, по строке) её не закрывает
  page.dispatch('click', { target: panel.children[0] })
  assert.equal(panel.hidden, false)

  // клик мимо — по странице — закрывает
  const pageNode = new FakeElement('div', page.document)
  page.document.body.appendChild(pageNode)
  page.dispatch('click', { target: pageNode })
  assert.equal(panel.hidden, true)
})

test('the filter control waits for the titlebar instead of landing in the page body', () => {
  const page = createPage({ blocks: [messageBlock('Бот')] })
  install(page)
  assert.equal(page.document.getElementById('max-electron-senders-toggle'), null)
  assert.equal(page.document.body.children.some(child => child.id === 'max-electron-senders-toggle'), false)

  const actions = new FakeElement('div', page.document)
  actions.id = 'max-shell-actions'
  const close = new FakeElement('button', page.document)
  close.id = 'max-shell-close'
  actions.appendChild(close)
  page.document.body.appendChild(actions)
  page.observer.callback()
  assert.equal(actions.children[0].id, 'max-electron-senders-toggle')
  assert.equal(actions.children[1].id, 'max-shell-close')
  assert.equal(page.document.body.children.includes(actions.children[0]), false)
})

test('the filter control is inserted at the START of the titlebar action group', () => {
  const page = createPage({ blocks: [messageBlock('Бот')] })
  const actions = new FakeElement('div', page.document)
  actions.id = 'max-shell-actions'
  page.document.body.appendChild(actions)
  const close = new FakeElement('button', page.document)
  close.id = 'max-shell-close'
  actions.appendChild(close)
  install(page)
  assert.equal(actions.children[0].id, 'max-electron-senders-toggle')
  assert.equal(actions.children[1].id, 'max-shell-close')
})

test('main injects the filter on trusted pages only and keeps it out of preload', () => {
  const main = fs.readFileSync(path.join(__dirname, '../app/main.js'), 'utf8')
  const begin = main.indexOf('function injectTitlebar')
  const end = main.indexOf('function injectNotifDedupe', begin)
  assert.notEqual(begin, -1)
  assert.notEqual(end, -1)
  const implementation = main.slice(begin, end)
  assert.match(implementation, /senderFilterScript\(state\.config\.hiddenSenders, state\.config\.hideSelectedSenders\)/)
  const preload = fs.readFileSync(path.join(__dirname, '../app/preload.js'), 'utf8')
  assert.doesNotMatch(preload, /hiddenSender|senderFilter/i)
})
test('фильтр распознаёт уведомления скрытого отправителя (группа и личка)', () => {
  const key = senderFilterKey('Назойливый Бот', 'https://i.oneme.ru/avatars/bot-1')
  const stored = [['__max_electron_hidden_senders_v1', JSON.stringify([{ key, label: 'Назойливый Бот' }])]]
  const page = createPage({ blocks: [messageBlock('Назойливый Бот')], stored })
  install(page)
  const filter = page.context.window.__maxSenderFilter
  // группа: имя отправителя приходит префиксом body «Имя: текст»
  assert.equal(filter.isHiddenNotification('Группа', 'Назойливый Бот: реклама', 'https://i.oneme.ru/avatars/chat-9?size=300'), true)
  // личка: в заголовке имя собеседника, body без имени
  assert.equal(filter.isHiddenNotification('Назойливый Бот', 'привет', 'https://i.oneme.ru/avatars/bot-1?size=300'), true)
  // тихий заголовок с 🔕
  assert.equal(filter.isHiddenNotification('Назойливый Бот 🔕', 'привет', ''), true)
  // чужой отправитель
  assert.equal(filter.isHiddenNotification('Группа', 'Другой: реклама', ''), false)
  // совпадение по ключу: имя в уведомлении с другим регистром/пробелами
  assert.equal(filter.isHiddenNotification('  назойливый   БОТ ', 'привет', 'https://i.oneme.ru/avatars/bot-1'), true)
  // состояние фильтра сохраняется для обёртки уведомлений
  assert.equal(filter.enabled(), true)
  assert.equal(page.store.get('__max_electron_sender_filter_on_v1'), '1')
})

test('выключенный фильтр не трогает уведомления', () => {
  const key = senderFilterKey('Назойливый Бот', 'https://i.oneme.ru/avatars/bot-1')
  const stored = [['__max_electron_hidden_senders_v1', JSON.stringify([{ key, label: 'Назойливый Бот' }])]]
  const page = createPage({ blocks: [messageBlock('Назойливый Бот')], stored })
  install(page, [], false)
  const filter = page.context.window.__maxSenderFilter
  assert.equal(filter.enabled(), false)
  assert.equal(page.store.get('__max_electron_sender_filter_on_v1'), '0')
  assert.equal(filter.isHiddenNotification('Назойливый Бот', 'привет', ''), false)
  assert.equal(install(page, [], true), 'updated')
  assert.equal(page.store.get('__max_electron_sender_filter_on_v1'), '1')
  assert.equal(filter.isHiddenNotification('Назойливый Бот', 'привет', ''), true)
})
