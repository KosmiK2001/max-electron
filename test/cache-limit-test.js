'use strict'

const test = require('node:test')
const assert = require('node:assert')

// features.js при загрузке не требует electron (только чистые helper'ы).
const { CACHE_LIMIT_DEFAULT_MB, CACHE_LIMIT_CHOICES, normalizeCacheLimitMB, cacheLimitBytes } = require('../app/features')

test('лимит кэша по умолчанию — 10 ГБ', () => {
  assert.equal(CACHE_LIMIT_DEFAULT_MB, 10240)
  assert.equal(normalizeCacheLimitMB(undefined), 10240)
  assert.equal(normalizeCacheLimitMB(null), 10240)
  assert.equal(normalizeCacheLimitMB(''), 10240)
  assert.equal(normalizeCacheLimitMB('abc'), 10240)
  assert.equal(normalizeCacheLimitMB(-5), 10240)
})

test('лимит кэша: 0 — без ограничения,bytes считаются в байтах', () => {
  assert.equal(normalizeCacheLimitMB(0), 0)
  assert.equal(normalizeCacheLimitMB('0'), 0)
  assert.equal(cacheLimitBytes(0), 0)
  assert.equal(cacheLimitBytes(10240), 10240 * 1024 * 1024)
  assert.equal(cacheLimitBytes(512), 512 * 1024 * 1024)
  assert.equal(normalizeCacheLimitMB('2048'), 2048)
})

test('в списке пресетов есть 10 ГБ по умолчанию и «без ограничения»', () => {
  assert.ok(CACHE_LIMIT_CHOICES.some((c) => c.mb === 10240 && /10/.test(c.label)))
  assert.ok(CACHE_LIMIT_CHOICES.some((c) => c.mb === 0))
  assert.equal(CACHE_LIMIT_CHOICES[0].mb, 10240)
})
