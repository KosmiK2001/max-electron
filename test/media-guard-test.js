'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const src = fs.readFileSync(path.join(__dirname, '../app/assets/media-guard.js'), 'utf8')

class FakeClassList {
  constructor (el) { this.el = el; this.set = new Set() }
  add (...names) { for (const n of names) this.set.add(n) }
  remove (...names) { for (const n of names) this.set.delete(n) }
  contains (name) { return this.set.has(name) }
}

class FakeElement {
  constructor (tag, document) {
    this.tagName = String(tag).toUpperCase()
    this.ownerDocument = document
    this.children = []
    this.parentElement = null
    this.attributes = new Map()
    this.dataset = {}
    this.style = {}
    this.classList = new FakeClassList(this)
    this.listeners = new Map()
    this.innerHTML = ''
    this.textContent = ''
    this.scrollLeft = 0
    this.scrollTop = 0
    this._width = 0
    this._height = 0
  }
  get parentNode () { return this.parentElement }
  get className () { return Array.from(this.classList.set).join(' ') }
  set className (v) {
    this.classList.set = new Set(String(v).split(/\s+/).filter(Boolean))
  }
  setAttribute (name, value) { this.attributes.set(name, String(value)) }
  getAttribute (name) { return this.attributes.has(name) ? this.attributes.get(name) : null }
  hasAttribute (name) { return this.attributes.has(name) }
  removeAttribute (name) { this.attributes.delete(name) }
  appendChild (child) { child.parentElement = this; this.children.push(child); return child }
  removeChild (child) {
    const i = this.children.indexOf(child)
    if (i >= 0) { this.children.splice(i, 1); child.parentElement = null }
    return child
  }
  get isConnected () {
    let n = this
    while (n) {
      if (n === n.ownerDocument || n === n.ownerDocument.body || n === n.ownerDocument.documentElement) return true
      n = n.parentElement
    }
    return false
  }
  addEventListener (type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(fn)
  }
  click () {
    const ev = { preventDefault () {}, stopPropagation () {} }
    for (const fn of (this.listeners.get('click') || [])) fn(ev)
  }
  closest (selector) {
    let n = this
    while (n) {
      if (matches(n, selector)) return n
      n = n.parentElement
    }
    return null
  }
  querySelectorAll (selector) {
    const out = []
    const walk = (el) => {
      for (const child of el.children) {
        if (matches(child, selector)) out.push(child)
        walk(child)
      }
    }
    walk(this)
    return out
  }
  querySelector (selector) { return this.querySelectorAll(selector)[0] || null }
  getBoundingClientRect () {
    return { left: 0, top: 0, width: this._width || 320, height: this._height || 180 }
  }
}

function matches (el, selector) {
  const sel = String(selector).trim()
  const attr = /^video\[data-max-shell-blocked="1"\]$/.test(sel)
  if (attr) return el.tagName === 'VIDEO' && el.dataset.maxShellBlocked === '1'
  if (sel.startsWith('.')) return el.classList.contains(sel.slice(1))
  return el.tagName === sel.toUpperCase()
}

class FakeVideo extends FakeElement {
  constructor (document) {
    super('video', document)
    this.autoplay = false
    this.srcObject = null
    this.loadCalls = 0
    this.pauseCalls = 0
    this.nativePlayCalls = 0
    this.paused = true
  }
  load () { this.loadCalls++ }
  pause () { this.pauseCalls++; this.paused = true }
  play () {
    this.nativePlayCalls++
    this.paused = false
    const p = Promise.resolve()
    return p
  }
}

function createPage ({ autoplay = false } = {}) {
  const docListeners = new Map()
  const document = {
    documentElement: null,
    head: null,
    body: null,
    createElement (tag) {
      return tag.toLowerCase() === 'video' ? new FakeVideo(document) : new FakeElement(tag, document)
    },
    getElementById (id) {
      const walk = (el) => {
        for (const c of el.children) {
          if (c.id === id) return c
          const hit = walk(c)
          if (hit) return hit
        }
        return null
      }
      return walk(document.documentElement)
    },
    addEventListener (type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, [])
      docListeners.get(type).push(fn)
    },
    querySelectorAll (selector) {
      return document.documentElement.querySelectorAll(selector)
    }
  }
  document.documentElement = new FakeElement('html', document)
  document.head = new FakeElement('head', document)
  document.body = new FakeElement('body', document)
  document.documentElement.appendChild(document.head)
  document.documentElement.appendChild(document.body)

  const window = { __MAX_MEDIA_AUTOPLAY__: autoplay, document }
  const context = {
    window,
    document,
    HTMLMediaElement: FakeVideo,
    getComputedStyle: () => ({ backgroundImage: '' }),
    MutationObserver: class { observe () {} disconnect () {} },
    setInterval: () => 0,
    clearInterval: () => {},
    console
  }
  vm.runInNewContext(src, context)
  return {
    document,
    window,
    api: window.__maxShellMedia,
    pointerDown () { for (const fn of (docListeners.get('pointerdown') || [])) fn({}) }
  }
}

function mountVideo (page, { poster = false, autoplay = false, direct = false, mark = false, ancestors = [] } = {}) {
  const host = page.document.createElement('div')
  const video = page.document.createElement('video')
  if (poster) video.setAttribute('poster', 'poster.jpg')
  if (autoplay) { video.autoplay = true; video.setAttribute('autoplay', '') }
  if (direct) {
    video.setAttribute('src', 'https://cdn.example/video.mp4')
  } else {
    const source = page.document.createElement('source')
    source.setAttribute('type', 'video/mp4')
    source.setAttribute('src', 'https://cdn.example/video.mp4')
    video.appendChild(source)
  }
  if (mark) {
    const markEl = page.document.createElement('div')
    markEl.className = 'mark'
    host.appendChild(markEl)
  }
  host.appendChild(video)
  let top = host
  for (const cls of ancestors) {
    const wrap = page.document.createElement('div')
    wrap.className = cls
    wrap.appendChild(top)
    top = wrap
  }
  page.document.body.appendChild(top)
  return { host, video, source: video.querySelector('source') }
}

test('видео с постером: источники снимаются, появляется кнопка, клик возвращает и запускает', () => {
  const page = createPage({ autoplay: false })
  const { host, video, source } = mountVideo(page, { poster: true })
  page.api.block(video)

  assert.equal(video.dataset.maxShellBlocked, '1')
  assert.equal(source.getAttribute('src'), null)
  assert.equal(video.getAttribute('preload'), 'none')
  assert.equal(video.loadCalls, 1)
  assert.notEqual(video.play, FakeVideo.prototype.play, 'play() должен быть заглушен')
  const gate = host.querySelector('.max-shell-media-gate')
  assert.ok(gate, 'должна быть кнопка-заглушка')
  assert.equal(gate.className.includes('--placeholder'), false)
  assert.equal(host.classList.contains('max-shell-media-host'), true)
  assert.equal(host.classList.contains('max-shell-media-blocked'), true)

  gate.click()
  assert.equal(video.dataset.maxShellAllowed, '1')
  assert.equal(video.dataset.maxShellBlocked, undefined)
  assert.equal(source.getAttribute('src'), 'https://cdn.example/video.mp4')
  assert.equal(video.getAttribute('preload'), null)
  assert.equal(host.querySelector('.max-shell-media-gate'), null)
  assert.equal(host.classList.contains('max-shell-media-blocked'), false)
  assert.equal(video.play, FakeVideo.prototype.play)
  assert.equal(video.nativePlayCalls, 1)
})

test('GIF (autoplay, без постера): autoplay снимается, заглушка с подписью GIF', () => {
  const page = createPage({ autoplay: false })
  const { host, video } = mountVideo(page, { mark: true, autoplay: true })
  page.api.block(video)

  assert.equal(video.dataset.maxShellBlocked, '1')
  assert.equal(video.hasAttribute('autoplay'), false)
  assert.equal(video.autoplay, false)
  const gate = host.querySelector('.max-shell-media-gate')
  assert.ok(gate.className.includes('--placeholder'))
  assert.ok(gate.innerHTML.includes('GIF'))
})

test('видео с прямым src (без <source>) тоже блокируется и восстанавливается', () => {
  const page = createPage({ autoplay: false })
  const { video } = mountVideo(page, { direct: true })
  page.api.block(video)
  assert.equal(video.getAttribute('src'), null)
  assert.equal(video.dataset.maxShellSrc, 'https://cdn.example/video.mp4')
  page.api.allow(video)
  assert.equal(video.getAttribute('src'), 'https://cdn.example/video.mp4')
})

test('после клика пользователя (жест) видео просмотрщика создаётся уже разрешённым', () => {
  const page = createPage({ autoplay: false })
  page.pointerDown()
  const { video, source } = mountVideo(page)
  page.api.block(video)
  assert.equal(video.dataset.maxShellAllowed, '1')
  assert.equal(video.dataset.maxShellBlocked, undefined)
  assert.equal(source.getAttribute('src'), 'https://cdn.example/video.mp4')
})

test('видео в пузыре сообщения после клика по чату всё равно блокируется', () => {
  const page = createPage({ autoplay: false })
  page.pointerDown()
  const { video, source, host } = mountVideo(page, { ancestors: ['messageWrapper'] })
  page.api.block(video)
  assert.equal(video.dataset.maxShellBlocked, '1')
  assert.equal(source.getAttribute('src'), null)
  assert.ok(host.querySelector('.max-shell-media-gate'))
})

test('кружок (.videoMessage) после клика создаётся разрешённым', () => {
  const page = createPage({ autoplay: false })
  page.pointerDown()
  const { video, source } = mountVideo(page, { ancestors: ['messageWrapper', 'videoMessage'] })
  page.api.block(video)
  assert.equal(video.dataset.maxShellAllowed, '1')
  assert.equal(source.getAttribute('src'), 'https://cdn.example/video.mp4')
})

test('setAuto(true) снимает блокировки, setAuto(false) блокирует новые видео', () => {
  const page = createPage({ autoplay: false })
  const a = mountVideo(page)
  page.api.block(a.video)
  assert.equal(a.video.dataset.maxShellBlocked, '1')

  page.api.setAuto(true)
  assert.equal(a.video.dataset.maxShellBlocked, undefined)
  assert.equal(a.source.getAttribute('src'), 'https://cdn.example/video.mp4')

  page.api.setAuto(false)
  const b = mountVideo(page)
  page.api.block(b.video)
  assert.equal(b.video.dataset.maxShellBlocked, '1')
})

test('видео, добавленное прямо в body, не блокируется и не прячет страницу', () => {
  const page = createPage({ autoplay: false })
  const v = page.document.createElement('video')
  const s = page.document.createElement('source')
  s.setAttribute('src', 'https://cdn.example/helper.mp4')
  v.appendChild(s)
  page.document.body.appendChild(v)
  page.api.block(v)
  assert.equal(v.dataset.maxShellBlocked, undefined)
  assert.equal(s.getAttribute('src'), 'https://cdn.example/helper.mp4')
  assert.equal(page.document.body.classList.contains('max-shell-media-blocked'), false)
  assert.equal(page.document.body.classList.contains('max-shell-media-host'), false)
})

test('у большого контейнера родные контролы не скрываются, но кнопка-заглушка есть', () => {
  const page = createPage({ autoplay: false })
  const host = page.document.createElement('div')
  host._width = 1920
  host._height = 1080
  const v = page.document.createElement('video')
  v._width = 320
  v._height = 180
  const s = page.document.createElement('source')
  s.setAttribute('src', 'https://cdn.example/v.mp4')
  v.appendChild(s)
  host.appendChild(v)
  page.document.body.appendChild(host)
  page.api.block(v)
  assert.equal(v.dataset.maxShellBlocked, '1')
  assert.equal(host.classList.contains('max-shell-media-blocked'), false)
  assert.ok(host.querySelector('.max-shell-media-gate'))
})

test('в режиме автоплея блокировка не срабатывает', () => {
  const page = createPage({ autoplay: true })
  const { video, source } = mountVideo(page)
  page.api.block(video)
  assert.equal(video.dataset.maxShellBlocked, undefined)
  assert.equal(source.getAttribute('src'), 'https://cdn.example/video.mp4')
})
