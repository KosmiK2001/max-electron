'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { normalizeHiddenSenders, senderFilterKey } = require('../app/features')

test('sender fingerprints are stable across name whitespace/case and rotating avatar query strings', () => {
  assert.equal(
    senderFilterKey('  Эхо   Бот ', 'https://cdn.example/avatar/42.png?token=old'),
    senderFilterKey('эхо бот', 'https://cdn.example/avatar/42.png?token=new')
  )
})

test('sender fingerprint distinguishes different visible avatar identities', () => {
  assert.notEqual(
    senderFilterKey('Эхо Бот', 'https://cdn.example/avatar/42.png'),
    senderFilterKey('Эхо Бот', 'https://cdn.example/avatar/99.png')
  )
})

test('sender fingerprint can be formed without an avatar, but not without a name', () => {
  assert.match(senderFilterKey('Бот без фото', ''), /^[0-9a-f]{16}$/)
  assert.equal(senderFilterKey('   ', ''), null)
})

test('hidden sender list accepts unique bounded entries and rejects malformed input', () => {
  const first = senderFilterKey('Бот', 'https://cdn.example/a.png')
  const second = senderFilterKey('Помощник', '')
  const normalized = normalizeHiddenSenders([
    { key: first, label: '  Бот   ' },
    { key: first, label: 'duplicate' },
    { key: second, label: 'Помощник' },
    { key: 'not-a-fingerprint', label: 'bad' },
    { key: senderFilterKey('  ', ''), label: 'empty' },
    null
  ])
  assert.deepEqual(normalized, [
    { key: first, label: 'Бот' },
    { key: second, label: 'Помощник' }
  ])
  assert.deepEqual(normalizeHiddenSenders('not an array'), [])
  assert.equal(normalizeHiddenSenders(Array.from({ length: 250 }, (_, i) => ({ key: i.toString(16).padStart(16, '0'), label: `u${i}` }))).length, 200)
})
