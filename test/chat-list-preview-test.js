'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const { senderFilterScript, senderFilterKey } = require('../app/features')

const PREVIEW_CLASS = 'max-electron-hidden-sender-preview'

class FakeClassList {
  constructor (el) { this.el = el }
  _list () { return String(this.el.className || '').split(/\s+/).filter(Boolean) }
  contains (name) { return this._list().includes(name) }
  add (name) { if (!this.contains(name)) this.el.className = [...this._list(), name].join(' ') }
  remove (name) { this.el.className = this._list().filter((item) => item !== name).join(' ') }
  toggle (name, force) {
    const add = force === undefined ? !this.contains(name) : Boolean(force)
    if (add) this.add(name); else this.remove(name)
    return add
  }
}

class FakeElement {
  constructor (tag, document, className = '') {
    this.tagName = String(tag).toUpperCase()
    this.ownerDocument = document
    this.children = []
    this.parentElement = null
    this.attributes = {}
    this.style = {}
    this.listeners = {}
    this._text = ''
    this._className = className
    this.classList = new FakeClassList(this)
  }

  set className (value) { this._className = String(value || '') }
  get className () { return this._className }
  set id (value) { this._id = String(value); if (this.ownerDocument && this.ownerDocument.elements) this.ownerDocument.elements.set(this._id, this) }
  get id () { return this._id }
  set textContent (value) { this._text = String(value); this.children = [] }
  get textContent () {
    if (this.children.length) return (this._text || '') + this.children.map((child) => child.textContent).join('')
    return this._text
  }

  setAttribute (name, value) { this.attributes[name] = String(value) }
  getAttribute (name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null }
  appendChild (child) { child.parentElement = this; this.children.push(child); return child }
  removeChild (child) { const i = this.children.indexOf(child); if (i >= 0) { this.children.splice(i, 1); child.parentElement = null }; return child }
  append (...children) { for (const child of children) this.appendChild(child) }
  get firstElementChild () { return this.children[0] || null }
  addEventListener (name, callback) { (this.listeners[name] ||= []).push(callback) }
  closest () { return null }

  querySelector (selector) {
    const tokens = String(selector).split(',').map((item) => item.trim())
    const match = (el) => tokens.some((token) => {
      if (token === 'h3') return el.tagName === 'H3'
      if (token.startsWith('.')) return el.classList.contains(token.slice(1))
      return false
    })
    const walk = (node) => {
      for (const child of node.children) {
        if (match(child)) return child
        const found = walk(child)
        if (found) return found
      }
      return null
    }
    return walk(this)
  }

  querySelectorAll (selector) {
    const sel = String(selector)
    if (sel.includes('messageWrapper')) {
      const out = []
      const walk = (node) => {
        for (const child of node.children) {
          if (child.classList.contains('messageWrapper')) out.push(child)
          walk(child)
        }
      }
      walk(this)
      return out
    }
    return []
  }
}

function makeCell ({ title, preview, selected = false }) {
  const document = { elements: new Map() }
  const cell = new FakeElement('button', document, 'cell svelte-abc123' + (selected ? ' cell--selected' : ''))
  const titleNode = new FakeElement('h3', document, 'title svelte-abc123')
  // как в реальном DOM: внутри h3.title есть span.name > span.text (имя чата)
  const nameNode = new FakeElement('span', document, 'name svelte-abc123')
  const titleText = new FakeElement('span', document, 'text svelte-abc123')
  titleText.textContent = title
  nameNode.appendChild(titleText)
  titleNode.appendChild(nameNode)
  const previewNode = new FakeElement('span', document, 'text svelte-abc123')
  previewNode.textContent = preview
  cell.appendChild(titleNode)
  cell.appendChild(previewNode)
  return { cell, titleNode, titleText, previewNode }
}

function createPage ({ cells = [], hidden = [], enabled = true, messages = [] } = {}) {
  const document = {
    elements: new Map(),
    listeners: {},
    createElement (tag) { return new FakeElement(tag, document) },
    getElementById (id) { return document.elements.get(id) || null },
    querySelectorAll (selector) {
      const sel = String(selector)
      if (sel.includes('ScrollListScrollable')) return scroller ? [scroller] : []
      if (sel === '.cell') return cells.map((item) => item.cell)
      return []
    },
    addEventListener (name, callback) { (document.listeners[name] ||= []).push(callback) }
  }
  document.head = new FakeElement('head', document)
  document.body = new FakeElement('body', document)
  let scroller = null
  if (messages.length) {
    scroller = new FakeElement('div', document, 'scrollable scrollListScrollable windowChatScrollListScrollable svelte-x')
    for (const msg of messages) {
      const cls = 'messageWrapper' + (msg.out ? ' messageWrapper--isOut' : '') + (msg.hidden ? ' max-electron-hidden-sender' : '')
      const block = new FakeElement('div', document, cls)
      if (msg.author) block.setAttribute('max-electron-author', msg.author)
      const content = new FakeElement('div', document, 'message')
      content.textContent = msg.text
      block.appendChild(content)
      scroller.appendChild(block)
    }
    document.body.appendChild(scroller)
  }
  const store = new Map()
  const key = senderFilterKey('Иван Петров', 'https://i.oneme.ru/avatars/u-1')
  if (hidden.length) store.set('__max_electron_hidden_senders_v1', JSON.stringify(hidden))
  const localStorage = {
    getItem (k) { return store.has(k) ? store.get(k) : null },
    setItem (k, v) { store.set(k, String(v)) }
  }
  const context = {
    location: { origin: 'https://web.max.ru', href: 'https://web.max.ru/' },
    document,
    localStorage,
    window: {},
    URL,
    TextEncoder,
    MutationObserver: class { constructor (cb) { this.cb = cb } observe () {} }
  }
  vm.runInNewContext(senderFilterScript([], enabled), context)
  return { context, document, store, filter: context.window.__maxSenderFilter, key }
}

const HIDDEN_IVAN = [{ key: senderFilterKey('Иван Петров', 'https://i.oneme.ru/avatars/u-1'), label: 'Иван Петров' }]

test('список чатов: превью группы «Иван П.: текст» скрывается для скрытого Ивана Петрова', () => {
  const hidden = makeCell({ title: 'Рабочий чат', preview: 'Иван П.: привет всем' })
  const page = createPage({ cells: [hidden], hidden: HIDDEN_IVAN })
  page.filter.apply()
  assert.equal(hidden.previewNode.classList.contains(PREVIEW_CLASS), true)
})

test('список чатов: личка/канал с названием скрытого отправителя — превью скрыто', () => {
  const dm = makeCell({ title: 'Иван Петров', preview: 'ну как там' })
  const channel = makeCell({ title: 'Иван Петров', preview: 'новость' })
  const page = createPage({ cells: [dm, channel], hidden: HIDDEN_IVAN })
  page.filter.apply()
  assert.equal(dm.previewNode.classList.contains(PREVIEW_CLASS), true)
  assert.equal(channel.previewNode.classList.contains(PREVIEW_CLASS), true)
})

test('список чатов: чужой отправитель не скрывается, полное имя в превью — скрывается', () => {
  const other = makeCell({ title: 'Рабочий чат', preview: 'Пётр: привет всем' })
  const fullName = makeCell({ title: 'Друзья', preview: 'Иван Петров: привет' })
  const page = createPage({ cells: [other, fullName], hidden: HIDDEN_IVAN })
  page.filter.apply()
  assert.equal(other.previewNode.classList.contains(PREVIEW_CLASS), false)
  assert.equal(fullName.previewNode.classList.contains(PREVIEW_CLASS), true)
})

test('список чатов: выключенный фильтр возвращает превью', () => {
  const hidden = makeCell({ title: 'Рабочий чат', preview: 'Иван П.: привет' })
  const page = createPage({ cells: [hidden], hidden: HIDDEN_IVAN, enabled: false })
  page.filter.apply()
  assert.equal(hidden.previewNode.classList.contains(PREVIEW_CLASS), false)
  page.filter.sync(true, [])
  assert.equal(hidden.previewNode.classList.contains(PREVIEW_CLASS), true)
})

test('список чатов: снятие отправителя из списка возвращает превью', () => {
  const hidden = makeCell({ title: 'Рабочий чат', preview: 'Иван П.: привет' })
  const page = createPage({ cells: [hidden], hidden: HIDDEN_IVAN })
  page.filter.apply()
  assert.equal(hidden.previewNode.classList.contains(PREVIEW_CLASS), true)
  page.filter.restore(HIDDEN_IVAN[0].key)
  assert.equal(hidden.previewNode.classList.contains(PREVIEW_CLASS), false)
})

test('уведомления: короткая форма имени в body совпадает с полной меткой', () => {
  const page = createPage({ hidden: HIDDEN_IVAN })
  assert.equal(page.filter.isHiddenNotification('Рабочий чат', 'Иван П.: привет', ''), true)
  assert.equal(page.filter.isHiddenNotification('Рабочий чат', 'Пётр И.: привет', ''), false)
})

test('список чатов: промах по .text в заголовке не ломает поиск превью', () => {
  const hidden = makeCell({ title: 'Рабочий чат', preview: 'Иван П.: привет всем' })
  const page = createPage({ cells: [hidden], hidden: HIDDEN_IVAN })
  page.filter.apply()
  assert.equal(hidden.previewNode.classList.contains(PREVIEW_CLASS), true)
  assert.equal(hidden.titleText.classList.contains(PREVIEW_CLASS), false)
})

test('список чатов: вместо скрытого превью — последнее видимое сообщение открытого чата', () => {
  const selected = makeCell({ title: 'пр-кт. Победы, д. 60', preview: 'Информер: Отключение электроэнергии', selected: true })
  const page = createPage({
    cells: [selected],
    hidden: [{ key: senderFilterKey('Информер', ''), label: 'Информер' }],
    messages: [
      { author: 'Наталья (МС)', text: 'Фото ПОСЛЕ уборки' },
      // в реальном DOM пузырь начинается с имени автора (span.author) — текст
      // приходит склеенным: «ИмяТекст» или «Имя Текст»
      { author: 'Сообщение_в_группы_МКД', text: 'Сообщение_в_группы_МКДТестовое сообщение для проверки рассылки' },
      { author: 'Информер', text: 'Отключение электроэнергии', hidden: true }
    ]
  })
  page.filter.apply()
  assert.equal(selected.previewNode.classList.contains(PREVIEW_CLASS), true)
  const fallback = selected.previewNode.querySelector('.max-electron-sender-preview-fallback')
  assert.ok(fallback, 'должна появиться подмена превью')
  assert.equal(fallback.textContent, 'Сообщение_в_группы_МКД: Тестовое сообщение для проверки рассылки')
})

test('список чатов: имя автора в тексте пузыря не дублируется в подмене', () => {
  const selected = makeCell({ title: 'Чат', preview: 'Информер: реклама', selected: true })
  const page = createPage({
    cells: [selected],
    hidden: [{ key: senderFilterKey('Информер', ''), label: 'Информер' }],
    messages: [
      { author: 'Иван Петров', text: 'Иван Петров: привет' },
      { author: 'Информер', text: 'реклама', hidden: true }
    ]
  })
  page.filter.apply()
  const fallback = selected.previewNode.querySelector('.max-electron-sender-preview-fallback')
  assert.equal(fallback.textContent, 'Иван Петров: привет')
})

test('список чатов: своё сообщение в подмене — с «Вы: », а без видимых — пусто', () => {
  const selected = makeCell({ title: 'Чат', preview: 'Информер: реклама', selected: true })
  const page = createPage({
    cells: [selected],
    hidden: [{ key: senderFilterKey('Информер', ''), label: 'Информер' }],
    messages: [
      { out: true, text: 'мой ответ' },
      { author: 'Информер', text: 'реклама', hidden: true }
    ]
  })
  page.filter.apply()
  const fallback = selected.previewNode.querySelector('.max-electron-sender-preview-fallback')
  assert.equal(fallback.textContent, 'Вы: мой ответ')

  const empty = makeCell({ title: 'Чат2', preview: 'Информер: спам', selected: true })
  const page2 = createPage({
    cells: [empty],
    hidden: [{ key: senderFilterKey('Информер', ''), label: 'Информер' }],
    messages: [{ author: 'Информер', text: 'спам', hidden: true }]
  })
  page2.filter.apply()
  assert.equal(empty.previewNode.querySelector('.max-electron-sender-preview-fallback'), null)
})

test('список чатов: в закрытом чате подмена берётся из кэша после просмотра', () => {
  const hiddenList = [{ key: senderFilterKey('Информер', ''), label: 'Информер' }]
  const shown = makeCell({ title: 'Рабочий чат', preview: 'Информер: реклама', selected: true })
  const page = createPage({
    cells: [shown],
    hidden: hiddenList,
    messages: [
      { author: 'Коллега', text: 'привет' },
      { author: 'Информер', text: 'реклама', hidden: true }
    ]
  })
  page.filter.apply()
  assert.equal(shown.previewNode.querySelector('.max-electron-sender-preview-fallback').textContent, 'Коллега: привет')

  const other = makeCell({ title: 'Рабочий чат', preview: 'Информер: реклама' })
  const page2 = createPage({ cells: [other], hidden: hiddenList })
  // кэш живёт в замыкании страницы — проверяем на той же странице
  page.document.querySelectorAll = (selector) => {
    if (String(selector).includes('ScrollListScrollable')) return page.document.body.children.filter((c) => c.classList.contains('scrollListScrollable'))
    if (selector === '.cell') return [shown.cell, other.cell]
    return []
  }
  page.filter.apply()
  assert.equal(other.previewNode.querySelector('.max-electron-sender-preview-fallback').textContent, 'Коллега: привет')
})
