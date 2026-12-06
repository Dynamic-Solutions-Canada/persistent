/**
 * The Home Assistant connection end to end against PostgreSQL and real routing,
 * run by `npm run test:integration` (docs/home-assistant-integration.md): OAuth
 * with PKCE, a token that reaches only the integration API, the event stream,
 * the create and Done actions, refresh rotation with reuse detection, and
 * revocation closing the stream. Needs DATABASE_URL to name a migrated,
 * disposable database ending in `_test`; it replaces its users.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import crypto from 'node:crypto'
import { WebSocket } from 'ws'

const testUrl = process.env.DATABASE_URL
const REDIRECT = 'https://my.home-assistant.io/redirect/oauth'

/** A single connection keeps session settings deterministic; refuse any non-test database. */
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

/** A PKCE verifier and its S256 challenge. */
function pkce() {
  const verifier = crypto.randomBytes(32).toString('base64url')
  const challenge = crypto
    .createHash('sha256')
    .update(verifier)
    .digest('base64url')
  return { verifier, challenge }
}

test('Home Assistant connects, acts and is cut off on revocation', async () => {
  configureTestDatabase()
  const { prisma } = await import('../../apps/api/src/lib/prisma.js')
  const { createApp } = await import('../../apps/api/src/app.js')
  const { createSession } =
    await import('../../apps/api/src/lib/auth-session.js')
  const { attachIntegrationEvents } =
    await import('../../apps/api/src/lib/integration-events.js')
  const { fireDueForReminder } =
    await import('../../apps/api/src/lib/scheduler.js')

  const server = createServer(createApp())
  const stopEvents = attachIntegrationEvents(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const origin = `http://127.0.0.1:${address.port}`

  /** Approve an authorize request as the signed-in user; returns the code. */
  async function authorize(cookie: string, challenge: string) {
    const response = await fetch(`${origin}/api/oauth/authorize`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: 'home-assistant',
        redirectUri: REDIRECT,
        state: 'opaque-state',
        codeChallenge: challenge,
        codeChallengeMethod: 'S256',
      }),
    })
    assert.equal(response.status, 200)
    const { redirectUrl } = (await response.json()) as { redirectUrl: string }
    const url = new URL(redirectUrl)
    assert.equal(`${url.origin}${url.pathname}`, REDIRECT)
    assert.equal(url.searchParams.get('state'), 'opaque-state')
    return url.searchParams.get('code') ?? ''
  }

  /** POST the token endpoint with a form body. */
  async function token(fields: Record<string, string>) {
    const response = await fetch(`${origin}/api/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: 'home-assistant', ...fields }),
    })
    return {
      status: response.status,
      body: (await response.json()) as Record<string, string>,
    }
  }

  /** Call the integration API with a bearer token. */
  async function api(
    accessToken: string,
    method: string,
    path: string,
    body?: unknown,
  ) {
    return fetch(`${origin}/api/integration/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${accessToken}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  }

  try {
    await prisma.user.deleteMany()
    const user = await prisma.user.create({
      data: { email: 'ha@example.test', displayName: 'Home' },
    })
    const session = await createSession(user.id)
    const cookie = `persistent_auth=${session.secret}`

    // The consent page's lookup refuses a foreign redirect without redirecting.
    const foreign = await fetch(
      `${origin}/api/oauth/client?client_id=home-assistant&redirect_uri=${encodeURIComponent('https://evil.example/cb')}&code_challenge_method=S256`,
    )
    assert.equal(foreign.status, 400)

    // A wrong verifier fails, and burns the code.
    const first = pkce()
    const burned = await authorize(cookie, first.challenge)
    const wrong = await token({
      grant_type: 'authorization_code',
      code: burned,
      redirect_uri: REDIRECT,
      code_verifier: pkce().verifier,
    })
    assert.equal(wrong.status, 400)
    assert.equal(wrong.body.error, 'invalid_grant')
    const replay = await token({
      grant_type: 'authorization_code',
      code: burned,
      redirect_uri: REDIRECT,
      code_verifier: first.verifier,
    })
    assert.equal(replay.body.error, 'invalid_grant')

    // The right verifier gets a token pair.
    const second = pkce()
    const code = await authorize(cookie, second.challenge)
    const issued = await token({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT,
      code_verifier: second.verifier,
    })
    assert.equal(issued.status, 200)
    assert.equal(issued.body.token_type, 'Bearer')
    assert.equal(issued.body.scope, 'reminders')
    const access = issued.body.access_token ?? ''

    // The token reaches the integration API and nothing else; a cookie never reaches it.
    assert.equal((await api(access, 'GET', '/account')).status, 200)
    const appRoute = await fetch(`${origin}/api/reminders`, {
      headers: { authorization: `Bearer ${access}` },
    })
    assert.equal(appRoute.status, 401)
    const cookieOnIntegration = await fetch(
      `${origin}/api/integration/v1/account`,
      { headers: { cookie } },
    )
    assert.equal(cookieOnIntegration.status, 401)

    // Open the event stream and collect what it sends.
    const events: Array<{ type: string; [key: string]: unknown }> = []
    const socket = new WebSocket(
      `ws://127.0.0.1:${address.port}/api/integration/v1/events`,
      { headers: { authorization: `Bearer ${access}` } },
    )
    socket.on('message', (data) => events.push(JSON.parse(String(data))))
    await once(socket, 'open')
    const waitFor = async (type: string) => {
      for (let i = 0; i < 100; i += 1) {
        const found = events.find((event) => event.type === type)
        if (found) return found
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      assert.fail(`no ${type} event; got ${events.map((e) => e.type)}`)
    }
    await waitFor('hello')

    // Creating a reminder due now raises created and fired, with its contents.
    const created = await api(access, 'POST', '/reminders', {
      title: 'Take out the bins',
      notes: 'Blue one too',
      checklist: ['Garbage', 'Recycling'],
    })
    assert.equal(created.status, 201)
    const createdEvent = await waitFor('reminder.created')
    assert.equal(
      (createdEvent.reminder as { title: string }).title,
      'Take out the bins',
    )
    const fired = (await waitFor('reminder.fired')) as {
      firing: {
        id: string
        reminder: { notes: string; checklist: Array<{ text: string }> }
      }
    }
    assert.equal(fired.firing.reminder.notes, 'Blue one too')
    assert.deepEqual(
      fired.firing.reminder.checklist.map((item) => item.text),
      ['Garbage', 'Recycling'],
    )

    // The firing is listed, and Done from HA completes it and raises completed.
    const firings = (await (await api(access, 'GET', '/firings')).json()) as {
      firings: Array<{ id: string }>
    }
    assert.ok(firings.firings.some((firing) => firing.id === fired.firing.id))
    const done = await api(
      access,
      'POST',
      `/firings/${fired.firing.id}/complete`,
    )
    assert.equal(done.status, 200)
    await waitFor('reminder.completed')

    // A reminder someone else shares with this account: its owner's fire and Done
    // reach the recipient's stream exactly once each, and no definition event
    // appears for a reminder that existed before the stream opened.
    const owner = await prisma.user.create({
      data: { email: 'owner@example.test', displayName: 'Owner' },
    })
    const ownerSession = await createSession(owner.id)
    const ownerCookie = `persistent_auth=${ownerSession.secret}`
    const longAgo = new Date(Date.now() - 24 * 60 * 60 * 1000)
    const shared = await prisma.reminder.create({
      data: {
        userId: owner.id,
        title: 'Feed the cat',
        type: 'NONE',
        typeData: {},
        schedule: { kind: 'none', timesOfDay: [] },
        startDate: '2026-01-01',
        createdAt: longAgo,
        shares: { create: { recipientId: user.id, permission: 'EDIT' } },
      },
    })
    const sharedFiring = await prisma.reminderOccurrence.create({
      data: {
        reminderId: shared.id,
        userId: owner.id,
        scheduledFor: new Date(Date.now() - 1000),
      },
    })
    // Reconnect, as Home Assistant does, so the new stream starts from what the
    // account can already see, including the shared reminder.
    socket.close()
    await once(socket, 'close')
    events.length = 0
    const recipientSocket = new WebSocket(
      `ws://127.0.0.1:${address.port}/api/integration/v1/events`,
      { headers: { authorization: `Bearer ${access}` } },
    )
    recipientSocket.on('message', (data) =>
      events.push(JSON.parse(String(data))),
    )
    await once(recipientSocket, 'open')
    await waitFor('hello')
    const closed = once(recipientSocket, 'close')

    await fireDueForReminder(shared.id)
    await waitFor('reminder.fired')
    const ownerDone = await fetch(
      `${origin}/api/occurrences/${sharedFiring.id}/ack`,
      { method: 'POST', headers: { cookie: ownerCookie } },
    )
    assert.equal(ownerDone.status, 200)
    await waitFor('reminder.completed')
    await new Promise((resolve) => setTimeout(resolve, 300))
    const sharedEvents = events
      .filter((event) => event.type !== 'hello')
      .map((event) => event.type)
    assert.deepEqual(sharedEvents, ['reminder.fired', 'reminder.completed'])

    // Refreshing rotates; replaying the old refresh token revokes the grant.
    const rotated = await token({
      grant_type: 'refresh_token',
      refresh_token: issued.body.refresh_token ?? '',
    })
    assert.equal(rotated.status, 200)
    assert.notEqual(rotated.body.refresh_token, issued.body.refresh_token)
    const reused = await token({
      grant_type: 'refresh_token',
      refresh_token: issued.body.refresh_token ?? '',
    })
    assert.equal(reused.body.error, 'invalid_grant')
    const [closeCode] = (await closed) as [number]
    assert.equal(closeCode, 4401)
    assert.equal(
      (await api(rotated.body.access_token ?? '', 'GET', '/account')).status,
      401,
    )

    // Settings no longer lists it.
    const grants = (await (
      await fetch(`${origin}/api/oauth/grants`, { headers: { cookie } })
    ).json()) as { grants: unknown[] }
    assert.equal(grants.grants.length, 0)
  } finally {
    await prisma.user.deleteMany()
    stopEvents()
    server.close()
    await prisma.$disconnect()
  }
})
