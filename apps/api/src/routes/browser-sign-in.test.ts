/** The browser handoff's refusals; the whole flow needs a database (scripts/dev). */
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { browserSignInRequestSchema } from '@persistent/shared'

process.env.DATABASE_URL ??= 'postgresql://localhost:5432/test'
process.env.CLIENT_ORIGIN = 'https://persistent-reminders.app'

const token = 'a'.repeat(43)

test('neither step works without its proof', async () => {
  const { createApp } = await import('../app.js')
  const server = createApp().listen(0)
  try {
    await new Promise<void>((resolve) => server.once('listening', resolve))
    const { port } = server.address() as AddressInfo
    const post = (step: string, body: unknown) =>
      fetch(`http://127.0.0.1:${port}/api/auth/desktop/${step}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://persistent-reminders.app',
        },
        body: JSON.stringify(body),
      })

    const request = { port: 50000, state: token, challenge: token }
    assert.equal((await post('approve', request)).status, 401)

    for (const body of [
      { code: token, verifier: token },
      { code: token },
      {},
    ]) {
      const reply = await post('complete', body)
      assert.equal(reply.status, 400)
      assert.equal(reply.headers.get('set-cookie'), null)
    }
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('a request names only an unprivileged port and two tokens', () => {
  const valid = { port: '50000', state: token, challenge: token }
  assert.equal(browserSignInRequestSchema.safeParse(valid).success, true)
  for (const change of [
    { port: '80' },
    { port: '70000' },
    { port: '50000@evil.example' },
    { state: 'short' },
    { challenge: `${token}=` },
  ])
    assert.equal(
      browserSignInRequestSchema.safeParse({ ...valid, ...change }).success,
      false,
      JSON.stringify(change),
    )
})
