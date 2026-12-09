/** Only the original address moves, only to the public one, and only with a session that reads back. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Cookie, CookiesGetFilter, CookiesSetDetails } from 'electron'
import {
  LEGACY_SERVER,
  PUBLIC_SERVER,
  copySessionCookie,
  hasSession,
  moveTarget,
  moveUrl,
  startupServer,
  validCarry,
  type CookieStore,
} from './session-move.js'

const NOW = 1_800_000_000

/** An in-memory cookie store keyed by origin, with an optional refusal to write. */
function fakeCookies(
  initial: Record<string, Partial<Cookie>[]>,
  options: { refuseWrites?: boolean } = {},
): CookieStore & { writes: CookiesSetDetails[] } {
  const jar = new Map(Object.entries(initial))
  const writes: CookiesSetDetails[] = []
  return {
    writes,
    get: async (filter: CookiesGetFilter) =>
      (jar.get(filter.url ?? '') ?? []).filter(
        (cookie) => cookie.name === filter.name,
      ) as Cookie[],
    set: async (details: CookiesSetDetails) => {
      writes.push(details)
      if (options.refuseWrites) return
      jar.set(details.url, [
        {
          name: details.name,
          value: details.value,
          httpOnly: details.httpOnly,
          expirationDate: details.expirationDate,
        },
      ])
    },
  }
}

const session = (value: string, expirationDate?: number) => ({
  name: 'persistent_auth',
  value,
  httpOnly: true,
  expirationDate,
})

test('only an install on exactly the original address moves, always to the public one', () => {
  assert.equal(moveTarget(LEGACY_SERVER), PUBLIC_SERVER)
  assert.equal(moveTarget(PUBLIC_SERVER), null)
  assert.equal(moveTarget('https://reminders.example.com'), null)
  assert.equal(moveTarget('http://localhost:5173'), null)
})

test('the carried fragment is accepted only in its exact shape and size', () => {
  assert.equal(
    validCarry('persistent-move=eyJhIjoiYiJ9'),
    'persistent-move=eyJhIjoiYiJ9',
  )
  assert.equal(validCarry('persistent-move='), 'persistent-move=')
  assert.equal(validCarry('persistent-move=abc+/='), null)
  assert.equal(validCarry('other=abc'), null)
  assert.equal(validCarry('persistent-move=abc#x'), null)
  assert.equal(validCarry(42), null)
  assert.equal(validCarry(`persistent-move=${'a'.repeat(8200)}`), null)
  assert.equal(
    moveUrl('persistent-move=abc'),
    `${PUBLIC_SERVER}/#persistent-move=abc`,
  )
  assert.equal(moveUrl(null), `${PUBLIC_SERVER}/`)
})

test('the session is copied with its secret and expiry, and confirmed by reading it back', async () => {
  const cookies = fakeCookies({
    [LEGACY_SERVER]: [session('secret', NOW + 100)],
  })

  assert.equal(await copySessionCookie(cookies, NOW), true)
  assert.deepEqual(cookies.writes, [
    {
      url: PUBLIC_SERVER,
      name: 'persistent_auth',
      value: 'secret',
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'lax',
      expirationDate: NOW + 100,
    },
  ])
  assert.equal(await hasSession(cookies, PUBLIC_SERVER, NOW), true)
})

test('nothing is copied without a live session, and a refused write reports failure', async () => {
  assert.equal(await copySessionCookie(fakeCookies({}), NOW), false)
  assert.equal(
    await copySessionCookie(
      fakeCookies({ [LEGACY_SERVER]: [session('old', NOW - 1)] }),
      NOW,
    ),
    false,
  )
  assert.equal(
    await copySessionCookie(
      fakeCookies(
        { [LEGACY_SERVER]: [session('secret')] },
        { refuseWrites: true },
      ),
      NOW,
    ),
    false,
  )
})

test('a session cookie without an expiry gets the server sliding window', async () => {
  const cookies = fakeCookies({ [LEGACY_SERVER]: [session('secret')] })
  assert.equal(await copySessionCookie(cookies, NOW), true)
  assert.equal(cookies.writes[0]?.expirationDate, NOW + 7 * 24 * 60 * 60)
})

test('an install that never saved a server stays where its session is', () => {
  assert.equal(startupServer(true, LEGACY_SERVER, false), LEGACY_SERVER)
  assert.equal(startupServer(true, PUBLIC_SERVER, true), PUBLIC_SERVER)
  assert.equal(startupServer(false, PUBLIC_SERVER, true), LEGACY_SERVER)
  assert.equal(startupServer(false, PUBLIC_SERVER, false), PUBLIC_SERVER)
})
