/** Only the browser answering this attempt may finish it, and the listener never outlives it. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { connect } from 'node:net'
import { BrowserSignInFlow, beginBrowserSignIn } from './browser-sign-in.js'

const server = 'https://persistent.example'
const code = 'c'.repeat(43)

/** The callback the server would build for an attempt, with changes for the bad cases. */
function callback(url: string, changes: Record<string, string> = {}): string {
  const request = new URL(url).searchParams
  const target = new URL(`http://127.0.0.1:${request.get('port')}/signed-in`)
  target.searchParams.set('code', changes.code ?? code)
  target.searchParams.set('state', changes.state ?? request.get('state')!)
  return target.href
}

test('the browser gets the challenge, never the secret, and its answer ends the attempt', async () => {
  const attempt = await beginBrowserSignIn(server)
  const url = new URL(attempt.url)
  assert.equal(url.origin + url.pathname, `${server}/desktop-sign-in`)
  assert.ok(!attempt.url.includes(attempt.verifier))
  assert.equal(
    url.searchParams.get('challenge'),
    createHash('sha256').update(attempt.verifier).digest('base64url'),
  )

  const reply = await fetch(callback(attempt.url), { redirect: 'manual' })
  assert.equal(reply.status, 302)
  assert.equal(
    reply.headers.get('location'),
    `${server}/desktop-sign-in?result=done`,
  )
  assert.equal(await attempt.code, code)
  await assert.rejects(fetch(callback(attempt.url)))
})

test('a wrong state, a malformed code or another path is refused without ending the attempt', async () => {
  const attempt = await beginBrowserSignIn(server)
  const other = new URL(callback(attempt.url))
  other.pathname = '/'
  for (const bad of [
    callback(attempt.url, { state: 's'.repeat(43) }),
    callback(attempt.url, { state: '' }),
    callback(attempt.url, { code: 'short' }),
    other.href,
  ])
    assert.equal((await fetch(bad, { redirect: 'manual' })).status, 404, bad)

  await fetch(callback(attempt.url), { redirect: 'manual' })
  assert.equal(await attempt.code, code)
})

test('a cancelled or expired attempt ends without a code', async () => {
  const cancelled = await beginBrowserSignIn(server)
  cancelled.cancel()
  assert.equal(await cancelled.code, null)

  const expired = await beginBrowserSignIn(server, 1)
  // The timer does not keep the process alive on its own.
  const alive = setInterval(() => {}, 50)
  assert.equal(await expired.code, null)
  clearInterval(alive)
})

test('a browser that goes away before its reply still delivers the code', async () => {
  const attempt = await beginBrowserSignIn(server)
  const target = new URL(callback(attempt.url))
  const socket = connect(Number(target.port), '127.0.0.1')
  socket.on('error', () => {})
  socket.write(
    `GET ${target.pathname}${target.search} HTTP/1.1\r\nHost: ${target.host}\r\n\r\n`,
    () => socket.resetAndDestroy(),
  )
  assert.equal(await Promise.race([attempt.code, delay()]), code)
})

/** A flow whose browser, window and page only record what they were asked. */
function recordedFlow(openBrowser = async (_url: string) => {}) {
  const opened: string[] = []
  const told: { type: string }[] = []
  const flow = new BrowserSignInFlow({
    server: () => server,
    openBrowser: async (url) => {
      opened.push(url)
      await openBrowser(url)
    },
    showApp: () => told.push({ type: 'shown' }),
    tellPage: (message) => told.push(message),
    log: () => {},
  })
  return { flow, opened, told }
}

/** Resolves to undefined after a moment, to bound a wait. */
const delay = (ms = 2000) =>
  new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms))

test('opening the browser again keeps the tab that is already open working', async () => {
  const { flow, opened, told } = recordedFlow()
  const running = flow.start()
  await flow.start()
  assert.equal(opened.length, 2)
  assert.equal(opened[0], opened[1])

  await fetch(callback(opened[0]!), { redirect: 'manual' })
  await running
  assert.deepEqual(
    told.map((message) => message.type),
    ['shown', 'browserSignIn'],
  )
})

test('a browser that cannot open is reported, and a cancelled attempt is not', async () => {
  const broken = recordedFlow(async () => {
    throw new Error('no browser')
  })
  await broken.flow.start()
  assert.deepEqual(broken.told, [{ type: 'browserSignInFailed' }])

  const { flow, opened, told } = recordedFlow()
  const running = flow.start()
  while (opened.length === 0) await delay(5)
  flow.cancel()
  await running
  assert.deepEqual(told, [])
})
