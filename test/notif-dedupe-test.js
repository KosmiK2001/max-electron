'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const src = fs.readFileSync(path.join(__dirname, '../app/assets/notif-dedupe.js'), 'utf8')

function create ({ hidden = [], filterOn = '1', filterImpl } = {}) {
  const store = new Map()
  store.set('__max_electron_hidden_senders_v1', JSON.stringify(hidden))
  if (filterOn !== null) store.set('__max_electron_sender_filter_on_v1', filterOn)
  const shown = []
  class BaseNotification {
    constructor (title, opts) {
      this.title = title
      this.opts = opts || {}
      shown.push(this)
    }

    close () {}
    addEventListener () {}
  }

  BaseNotification.permission = 'granted'
  class FakeMediaElement {
    constructor () { this.currentTime = 7; this.pauseCalls = 0; this.playCalls = 0 }
    play () { this.playCalls++; return Promise.resolve() }
    pause () { this.pauseCalls++ }
  }
  const window = { Notification: BaseNotification, HTMLMediaElement: FakeMediaElement }
  if (filterImpl) window.__maxSenderFilter = { isHiddenNotification: filterImpl }
  const localStorage = {
    getItem (key) { return store.has(key) ? store.get(key) : null },
    setItem (key, value) { store.set(key, String(value)) }
  }
  vm.runInNewContext(src, { window, localStorage, console })
  return { Wrapped: window.Notification, base: BaseNotification, Media: window.HTMLMediaElement, shown, store }
}

test('уведомление от скрытого отправителя не показывается', () => {
  const calls = []
  const page = create({
    filterImpl: (title, body, icon) => {
      calls.push({ title, body, icon })
      return title === 'Группа' && body.startsWith('Бот:')
    }
  })
  const note = new page.Wrapped('Группа', { body: 'Бот: новости', icon: 'https://i.oneme.ru/avatars/chat.jpg' })
  assert.equal(page.shown.length, 0)
  assert.equal(typeof note.close, 'function')
  assert.equal(typeof note.addEventListener, 'function')
  assert.deepEqual(calls, [{ title: 'Группа', body: 'Бот: новости', icon: 'https://i.oneme.ru/avatars/chat.jpg' }])
})

test('обычное уведомление показывается как раньше', () => {
  const page = create({ filterImpl: () => false })
  new page.Wrapped('Чат', { body: 'привет' })
  assert.equal(page.shown.length, 1)
  assert.equal(page.shown[0].title, 'Чат')
})

test('дедупликация повторов продолжает работать после фильтра', () => {
  const page = create({ filterImpl: () => false })
  new page.Wrapped('Чат', { body: 'привет' })
  new page.Wrapped('Чат', { body: 'привет' })
  assert.equal(page.shown.length, 1)
})

test('запасной путь по localStorage: группа «Имя: текст» и личка по заголовку', () => {
  const hidden = [{ key: '0123456789abcdef', label: 'Назойливый Бот' }]
  const page = create({ hidden })
  new page.Wrapped('Группа', { body: 'Назойливый Бот: реклама' })
  new page.Wrapped('Назойливый Бот', { body: 'привет' })
  assert.equal(page.shown.length, 0)
  new page.Wrapped('Группа', { body: 'Назойливый Бот2: реклама' })
  assert.equal(page.shown.length, 1)
})

test('выключенный фильтр не подавляет уведомления', () => {
  const hidden = [{ key: '0123456789abcdef', label: 'Назойливый Бот' }]
  const page = create({ hidden, filterOn: '0' })
  new page.Wrapped('Группа', { body: 'Назойливый Бот: реклама' })
  assert.equal(page.shown.length, 1)
})

test('тихий значок 🔕 в заголовке не мешает совпадению', () => {
  const hidden = [{ key: '0123456789abcdef', label: 'Назойливый Бот' }]
  const page = create({ hidden })
  new page.Wrapped('Назойливый Бот 🔕', { body: 'привет' })
  assert.equal(page.shown.length, 0)
})

test('подавленное уведомление скрытого отправителя глушит и звук уведомления', () => {
  const page = create({ filterImpl: () => true })
  const audio = new page.Media()
  audio.play()
  new page.Wrapped('Скрытый', { body: 'привет' })
  assert.equal(page.shown.length, 0)
  assert.equal(audio.pauseCalls, 1)
  assert.equal(audio.currentTime, 0)
})

test('звук не трогаем, если уведомление показано или пауза была давно', async () => {
  const page = create({ filterImpl: () => false })
  const audio = new page.Media()
  audio.play()
  new page.Wrapped('Обычный', { body: 'привет' })
  assert.equal(page.shown.length, 1)
  assert.equal(audio.pauseCalls, 0)

  const hidden = create({ filterImpl: () => true })
  const late = new hidden.Media()
  late.play()
  await new Promise((resolve) => setTimeout(resolve, 120))
  new hidden.Wrapped('Скрытый', { body: 'привет' })
  assert.equal(hidden.shown.length, 0)
  assert.equal(late.pauseCalls, 0)
})
