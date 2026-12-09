import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import http from 'node:http'
import { test } from 'node:test'

// The production shape, set before the app (and so env.ts) is first imported.
process.env.DATABASE_URL ??= 'postgresql://localhost:5432/test'
process.env.CLIENT_ORIGIN =
  'https://persistent-reminders.app,https://persistent.dynamic-solutions.ca'
process.env.MOVE_SESSIONS_TO = 'https://persistent-reminders.app'

/** A response reduced to what these tests read. */
interface Reply {
  status: number
  headers: Headers
  json(): Promise<unknown>
}

/**
 * Run requests against the real app with a chosen Host header, following no redirects.
 * `fetch` cannot set Host (it is a forbidden header), so this uses node:http.
 */
async function withApp(
  run: (
    get: (path: string, host: string, cookie?: string) => Promise<Reply>,
  ) => Promise<void>,
): Promise<void> {
  const { createApp } = await import('../app.js')
  const server = createApp().listen(0)
  try {
    await new Promise<void>((resolve) => server.once('listening', resolve))
    const { port } = server.address() as AddressInfo
    await run(
      (path, host, cookie) =>
        new Promise<Reply>((resolve, reject) => {
          const request = http.request(
            {
              host: '127.0.0.1',
              port,
              path,
              headers: { host, ...(cookie ? { cookie } : {}) },
            },
            (response) => {
              let body = ''
              response.setEncoding('utf8')
              response.on('data', (chunk: string) => (body += chunk))
              response.on('end', () => {
                const headers = new Headers()
                for (const [name, value] of Object.entries(response.headers)) {
                  if (value === undefined) continue
                  headers.set(
                    name,
                    Array.isArray(value) ? value.join(', ') : value,
                  )
                }
                resolve({
                  status: response.statusCode ?? 0,
                  headers,
                  json: async () => JSON.parse(body) as unknown,
                })
              })
            },
          )
          request.on('error', reject)
          request.end()
        }),
    )
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test('the config tells pages where to move', async () => {
  await withApp(async (get) => {
    const response = await get(
      '/api/auth/config',
      'persistent.dynamic-solutions.ca',
    )
    const body = (await response.json()) as { moveTo: string | null }
    assert.equal(body.moveTo, 'https://persistent-reminders.app')
  })
})

test("start sets this browser's state and sends only its hash to the original host", async () => {
  await withApp(async (get) => {
    const response = await get(
      '/api/auth/move/start?path=%2Freminders%2Fabc',
      'persistent-reminders.app',
    )
    assert.equal(response.status, 302)
    const cookie = response.headers.get('set-cookie') ?? ''
    const state = /persistent_move=([^;]+)/.exec(cookie)?.[1]
    assert.ok(state, 'state cookie set')
    assert.match(cookie, /HttpOnly/)

    const location = new URL(response.headers.get('location') ?? '')
    assert.equal(location.origin, 'https://persistent.dynamic-solutions.ca')
    assert.equal(location.pathname, '/api/auth/move/issue')
    assert.equal(location.searchParams.get('path'), '/reminders/abc')
    assert.notEqual(location.searchParams.get('s'), state)
  })
})

test('start on the wrong host or with an unsafe path never leaves the target', async () => {
  await withApp(async (get) => {
    const wrongHost = await get(
      '/api/auth/move/start?path=/x',
      'persistent.dynamic-solutions.ca',
    )
    assert.equal(
      wrongHost.headers.get('location'),
      'https://persistent-reminders.app/x',
    )
    assert.equal(wrongHost.headers.get('set-cookie'), null)

    const unsafe = await get(
      '/api/auth/move/start?path=%2F%2Fevil.example',
      'persistent-reminders.app',
    )
    const location = new URL(unsafe.headers.get('location') ?? '')
    assert.equal(location.searchParams.get('path'), '/')
  })
})

test('issue without a session sends the browser on signed out, with no code', async () => {
  await withApp(async (get) => {
    const hash = 'a'.repeat(43)
    const response = await get(
      `/api/auth/move/issue?s=${hash}&path=%2F`,
      'persistent.dynamic-solutions.ca',
    )
    const location = new URL(response.headers.get('location') ?? '')
    assert.equal(location.origin, 'https://persistent-reminders.app')
    assert.equal(location.pathname, '/api/auth/move/complete')
    assert.equal(location.searchParams.get('code'), null)
  })
})

test('complete with an unknown code clears the state and lands signed out', async () => {
  await withApp(async (get) => {
    const response = await get(
      '/api/auth/move/complete?code=forged&path=%2Fsettings',
      'persistent-reminders.app',
      'persistent_move=some-state',
    )
    assert.equal(response.status, 302)
    assert.equal(response.headers.get('location'), '/settings')
    const cookie = response.headers.get('set-cookie') ?? ''
    assert.match(cookie, /persistent_move=;/)
    assert.doesNotMatch(cookie, /persistent_auth=/)
  })
})
