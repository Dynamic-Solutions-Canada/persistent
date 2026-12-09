import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'

// The moved production shape: the new public address first, the original host kept and pinned
// as the passkey domain. Set before the app (and so env.ts) is first imported.
process.env.DATABASE_URL ??= 'postgresql://localhost:5432/test'
process.env.CLIENT_ORIGIN =
  'https://persistent-reminders.app,https://persistent.dynamic-solutions.ca'
process.env.WEBAUTHN_RP_ID = 'persistent.dynamic-solutions.ca'

test('the passkey domain lists the new address as a related origin', async () => {
  const { createApp } = await import('../app.js')
  const server = createApp().listen(0)
  try {
    await new Promise<void>((resolve) => server.once('listening', resolve))
    const { port } = server.address() as AddressInfo
    const response = await fetch(
      `http://127.0.0.1:${port}/.well-known/webauthn`,
    )

    assert.equal(response.status, 200)
    // Exactly application/json, with no charset, like assetlinks.json.
    assert.equal(response.headers.get('content-type'), 'application/json')
    // Fetched by the browser for another site, so it must be readable cross-origin.
    assert.equal(response.headers.get('access-control-allow-origin'), '*')
    assert.equal(
      response.headers.get('cross-origin-resource-policy'),
      'cross-origin',
    )
    assert.deepEqual(await response.json(), {
      origins: ['https://persistent-reminders.app'],
    })
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
