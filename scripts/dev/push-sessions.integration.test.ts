/**
 * Push registrations belong to the sign-in that made them, against PostgreSQL, run by
 * `npm run test:integration` (TEST-7). It needs DATABASE_URL to name a migrated, disposable
 * database whose name ends in `_test`, and it replaces that database's users.
 *
 * It proves what a signed-out phone relies on: registering records the caller's session,
 * signing out deletes that registration with the session, and delivery reaches only
 * registrations whose session is live (or that predate sessions), never another account's.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'

const testUrl = process.env.DATABASE_URL

/** Refuse anything but a disposable `_test` database, on a single connection. */
function configureTestDatabase(): void {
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
}

test('a push registration lasts only as long as the sign-in that made it', async () => {
  configureTestDatabase()
  const { prisma } = await import('../../apps/api/src/lib/prisma.js')
  const { createApp } = await import('../../apps/api/src/app.js')
  const { createSession, hashSecret } =
    await import('../../apps/api/src/lib/auth-session.js')
  const { deliverableSubscriptions } =
    await import('../../apps/api/src/lib/delivery/subscriptions.js')
  const server = createApp().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const origin = `http://127.0.0.1:${address.port}`

  /** POST through real routing and cookie authentication. */
  function post(path: string, cookie: string, body?: unknown) {
    return fetch(`${origin}${path}`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  }

  /** The endpoints delivery would reach for an account, sorted. */
  async function reachable(userId: string): Promise<string[]> {
    const rows = await deliverableSubscriptions(userId, ['FCM'])
    return rows.map((row) => row.endpoint).sort()
  }

  try {
    await prisma.user.deleteMany()

    // --- Fixtures: one account with a phone and a tablet, and an unrelated account.
    const me = await prisma.user.create({ data: { email: 'me@example.test' } })
    const other = await prisma.user.create({
      data: { email: 'other@example.test' },
    })
    const phone = await createSession(me.id)
    const tablet = await createSession(me.id)
    const otherSession = await createSession(other.id)
    const cookie = (secret: string) => `persistent_auth=${secret}`

    // --- Registering records the caller's own session.
    for (const [secret, token] of [
      [phone.secret, 'phone-token'],
      [tablet.secret, 'tablet-token'],
      [otherSession.secret, 'other-token'],
    ]) {
      const response = await post('/api/push/subscriptions', cookie(secret), {
        kind: 'FCM',
        token,
      })
      assert.equal(response.status, 201)
    }
    const phoneSession = await prisma.session.findUniqueOrThrow({
      where: { secretHash: hashSecret(phone.secret) },
    })
    const phoneRow = await prisma.pushSubscription.findUniqueOrThrow({
      where: { endpoint: 'phone-token' },
    })
    assert.equal(phoneRow.sessionId, phoneSession.id)
    assert.equal(phoneRow.userId, me.id)

    // --- A registration from before sessions were recorded still gets pushes; one whose
    // session expired does not.
    await prisma.pushSubscription.create({
      data: { userId: me.id, kind: 'FCM', endpoint: 'legacy-token' },
    })
    const stale = await prisma.session.create({
      data: {
        userId: me.id,
        secretHash: hashSecret('stale'),
        expiresAt: new Date(Date.now() - 1000),
      },
    })
    await prisma.pushSubscription.create({
      data: {
        userId: me.id,
        kind: 'FCM',
        endpoint: 'expired-token',
        sessionId: stale.id,
      },
    })
    assert.deepEqual(await reachable(me.id), [
      'legacy-token',
      'phone-token',
      'tablet-token',
    ])
    assert.deepEqual(await reachable(other.id), ['other-token'])

    // --- Signing out on the phone takes only the phone off the account.
    const logout = await post('/api/auth/logout', cookie(phone.secret))
    assert.equal(logout.status, 200)
    assert.deepEqual(await reachable(me.id), ['legacy-token', 'tablet-token'])
    assert.equal(
      await prisma.pushSubscription.count({
        where: { endpoint: 'phone-token' },
      }),
      0,
    )
    assert.ok(
      (
        await prisma.session.findUniqueOrThrow({
          where: { id: phoneSession.id },
        })
      ).revokedAt,
    )
    assert.deepEqual(await reachable(other.id), ['other-token'])

    // --- The signed-out phone can no longer register itself.
    const again = await post('/api/push/subscriptions', cookie(phone.secret), {
      kind: 'FCM',
      token: 'phone-token',
    })
    assert.equal(again.status, 401)
  } finally {
    server.close()
    await prisma.user.deleteMany()
    await prisma.$disconnect()
  }
})
