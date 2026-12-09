import assert from 'node:assert/strict'
import { test } from 'node:test'

process.env.DATABASE_URL ??= 'postgresql://localhost:5432/test'
const { buildRelyingParty } = await import('./webauthn.js')

const app = 'android:apk-key-hash:abc'

test('without a pinned id, the first web origin names the relying party', () => {
  assert.deepEqual(
    buildRelyingParty(['https://persistent.example.com'], undefined, [app]),
    {
      id: 'persistent.example.com',
      origins: ['https://persistent.example.com', app],
      relatedOrigins: [],
    },
  )
})

test('a pinned id survives the public address moving to another domain', () => {
  // The moved deployment: the new address first, the original host kept for older apps.
  const rp = buildRelyingParty(
    [
      'https://persistent-reminders.app',
      'https://persistent.dynamic-solutions.ca',
    ],
    'persistent.dynamic-solutions.ca',
    [app],
  )

  assert.equal(rp.id, 'persistent.dynamic-solutions.ca')
  assert.deepEqual(rp.origins, [
    'https://persistent-reminders.app',
    'https://persistent.dynamic-solutions.ca',
    app,
  ])
  assert.deepEqual(rp.relatedOrigins, ['https://persistent-reminders.app'])
})

test('origins on a subdomain of the id are not related origins', () => {
  const rp = buildRelyingParty(
    [
      'https://app.example.com',
      'https://example.com',
      'https://notexample.com',
    ],
    'example.com',
    [],
  )

  assert.deepEqual(rp.relatedOrigins, ['https://notexample.com'])
})

test('no web origin leaves passkeys without an id', () => {
  assert.throws(() => buildRelyingParty([], 'example.com', []), /CLIENT_ORIGIN/)
})
