/**
 * PostgreSQL test of signing a desktop app in through the browser
 * (apps/api/src/routes/browser-sign-in.ts), run by `npm run test:integration`. It needs
 * DATABASE_URL to name a migrated, disposable database whose name ends in `_test`; it creates
 * one user and its sessions there and deletes them.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'

const ORIGIN = 'https://persistent-reminders.app'

/** Refuse anything but a disposable `_test` database, with one connection. */
function configureTestDatabase(): void {
  const testUrl = process.env.DATABASE_URL
  assert.ok(
    testUrl,
    'Set DATABASE_URL to a migrated disposable database ending in _test.',
  )
  const url = new URL(testUrl)
  assert.match(
    url.pathname,
    /_test$/,
    'Refusing a database whose name does not end in _test.',
  )
  url.searchParams.set('connection_limit', '1')
  process.env.DATABASE_URL = url.href
  process.env.CLIENT_ORIGIN = ORIGIN
}

test("the browser's session signs the app in once, with a session of its own", async () => {
  configureTestDatabase()
  const { prisma } = await import('../../apps/api/src/lib/prisma.js')
  const { createSession, hashSecret } =
    await import('../../apps/api/src/lib/auth-session.js')
  const { createApp } = await import('../../apps/api/src/app.js')
  const user = await prisma.user.create({
    data: { email: `browser-sign-in-${Date.now()}@example.test` },
  })
  const server = createApp().listen(0)
  try {
    await new Promise<void>((resolve) => server.once('listening', resolve))
    const { port } = server.address() as AddressInfo
    const browser = await createSession(user.id)
    const post = (step: string, body: unknown, headers = {}) =>
      fetch(`http://127.0.0.1:${port}/api/auth/desktop/${step}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      })
    const cookie = `persistent_auth=${browser.secret}`
    const verifier = randomBytes(32).toString('base64url')
    const state = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const request = { port: 50123, state, challenge }

    /** Approve in the browser and return the code it would carry to the app. */
    async function approvedCode(): Promise<string> {
      const reply = await post('approve', request, { cookie, origin: ORIGIN })
      assert.equal(reply.status, 200)
      const { redirectTo } = (await reply.json()) as { redirectTo: string }
      const target = new URL(redirectTo)
      assert.equal(target.origin, 'http://127.0.0.1:50123')
      assert.equal(target.searchParams.get('state'), state)
      return target.searchParams.get('code')!
    }

    // Another site, or no Origin at all, cannot approve with the browser's cookie.
    for (const headers of [
      { cookie },
      { cookie, origin: 'https://evil.example' },
    ])
      assert.equal((await post('approve', request, headers)).status, 403)

    // A code seen by anyone else is useless, and trying it spends it.
    const stolen = await approvedCode()
    const wrong = { code: stolen, verifier: 'x'.repeat(43) }
    assert.equal((await post('complete', wrong)).status, 400)
    assert.equal(
      (await post('complete', { code: stolen, verifier })).status,
      400,
    )

    const code = await approvedCode()
    const done = await post('complete', { code, verifier })
    assert.equal(done.status, 200)
    const body = (await done.json()) as { user: { id: string } }
    assert.equal(body.user.id, user.id)
    const secret = /persistent_auth=([^;]+)/.exec(
      done.headers.get('set-cookie') ?? '',
    )?.[1]
    assert.ok(secret)
    assert.notEqual(secret, browser.secret)
    const session = await prisma.session.findUnique({
      where: { secretHash: hashSecret(secret) },
    })
    assert.equal(session?.userId, user.id)

    assert.equal((await post('complete', { code, verifier })).status, 400)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    await prisma.user.delete({ where: { id: user.id } })
    await prisma.$disconnect()
  }
})
