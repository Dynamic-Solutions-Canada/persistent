/**
 * PostgreSQL test of the whole session move (apps/api/src/routes/session-move.ts), run by
 * `npm run test:integration`. It needs DATABASE_URL to name a migrated, disposable database
 * whose name ends in `_test`; it creates one user and its sessions there and deletes them.
 *
 * It drives the real app through its three redirects with chosen Host headers, as nginx passes
 * them, and checks that a browser signed in on the original address ends up with a new session
 * on the public one, and that a code is useless to any other browser or a second time.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'

const testUrl = process.env.DATABASE_URL
const SOURCE = 'persistent.dynamic-solutions.ca'
const TARGET = 'persistent-reminders.app'

/** Refuse anything but a disposable `_test` database, with one connection. */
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
  process.env.CLIENT_ORIGIN = `https://${TARGET},https://${SOURCE}`
  process.env.MOVE_SESSIONS_TO = `https://${TARGET}`
}

interface Reply {
  status: number
  location: URL | null
  cookies: Map<string, string>
}

/** One GET with a chosen Host header and cookies, following no redirect. */
function get(
  port: number,
  url: URL | string,
  host: string,
  cookies: Record<string, string> = {},
): Promise<Reply> {
  const target = typeof url === 'string' ? new URL(url, `https://${host}`) : url
  const cookie = Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ')
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: '127.0.0.1',
        port,
        path: target.pathname + target.search,
        headers: { host, ...(cookie ? { cookie } : {}) },
      },
      (response) => {
        response.resume()
        response.on('end', () => {
          const set = new Map<string, string>()
          for (const line of response.headers['set-cookie'] ?? []) {
            const [pair] = line.split(';')
            const index = (pair ?? '').indexOf('=')
            set.set(pair!.slice(0, index), pair!.slice(index + 1))
          }
          const location = response.headers.location
          resolve({
            status: response.statusCode ?? 0,
            location: location ? new URL(location, `https://${host}`) : null,
            cookies: set,
          })
        })
      },
    )
    request.on('error', reject)
    request.end()
  })
}

test('a session on the original address moves to the public one, once, for this browser only', async () => {
  configureTestDatabase()
  const { prisma } = await import('../../apps/api/src/lib/prisma.js')
  const { createSession, hashSecret } =
    await import('../../apps/api/src/lib/auth-session.js')
  const { createApp } = await import('../../apps/api/src/app.js')
  const email = 'session-move@example.test'

  await prisma.user.deleteMany({ where: { email } })
  const user = await prisma.user.create({ data: { email } })
  const original = await createSession(user.id)
  const server = createApp().listen(0)

  try {
    await new Promise<void>((resolve) => server.once('listening', resolve))
    const { port } = server.address() as AddressInfo

    // 1. The browser starts on the public address and gets its state.
    const start = await get(
      port,
      '/api/auth/move/start?path=%2Fupcoming',
      TARGET,
    )
    const state = start.cookies.get('persistent_move')
    assert.ok(state)
    assert.equal(start.location?.host, SOURCE)

    // 2. The original address, with its session, issues a code bound to that state.
    const issue = await get(port, start.location!, SOURCE, {
      persistent_auth: original.secret,
    })
    assert.equal(issue.location?.host, TARGET)
    const code = issue.location?.searchParams.get('code')
    assert.ok(code)

    // Another browser (a different state) cannot use the code, and that spends it.
    const forged = await get(port, issue.location!, TARGET, {
      persistent_move: 'someone-elses-state',
    })
    assert.equal(forged.cookies.get('persistent_auth'), undefined)

    // So the real browser has to start again; this time it completes.
    const again = await get(
      port,
      '/api/auth/move/start?path=%2Fupcoming',
      TARGET,
    )
    const secondState = again.cookies.get('persistent_move')!
    const secondIssue = await get(port, again.location!, SOURCE, {
      persistent_auth: original.secret,
    })
    const complete = await get(port, secondIssue.location!, TARGET, {
      persistent_move: secondState,
    })
    assert.equal(complete.location?.pathname, '/upcoming')
    const moved = complete.cookies.get('persistent_auth')
    assert.ok(moved, 'a session cookie on the public address')
    assert.notEqual(moved, original.secret)

    const session = await prisma.session.findUnique({
      where: { secretHash: hashSecret(decodeURIComponent(moved)) },
    })
    assert.equal(session?.userId, user.id)

    // The original session keeps working: an installed app in the same profile uses it.
    const kept = await prisma.session.findUnique({
      where: { secretHash: hashSecret(original.secret) },
    })
    assert.equal(kept?.revokedAt, null)

    // The same code a second time starts nothing.
    const replay = await get(port, secondIssue.location!, TARGET, {
      persistent_move: secondState,
    })
    assert.equal(replay.cookies.get('persistent_auth'), undefined)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    await prisma.user.deleteMany({ where: { email } })
    await prisma.$disconnect()
  }
})
