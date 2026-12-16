/**
 * The live connection at `/ws`, over real sockets with only the database replaced: who receives
 * an event, who is refused, and that one bad connection never stops the server for the others.
 */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { connect, type AddressInfo, type Socket } from 'node:net'
import { mock, test, type TestContext } from 'node:test'
import { WebSocket, type ClientOptions } from 'ws'
import type { PrismaClient } from '../generated/prisma/client.js'

process.env.DATABASE_URL ??= 'postgresql://localhost:5432/test'

const HEARTBEAT_MS = 30_000

/** What the next session lookups wait for; a test replaces it to hold or fail them. */
let beforeLookup: () => Promise<void> = async () => {}

/** Sessions by secret hash. Recent activity, so resolving one writes nothing. */
const userIdBySecretHash = new Map<string, string>()
const testGlobal = globalThis as unknown as { prisma: PrismaClient }
testGlobal.prisma = {
  session: {
    findUnique: async (query: { where: { secretHash: string } }) => {
      await beforeLookup()
      const userId = userIdBySecretHash.get(query.where.secretHash)
      if (!userId) return null
      return {
        id: `session-${userId}`,
        userId,
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: null,
        lastSeenAt: new Date(),
      }
    },
  },
} as unknown as PrismaClient

const { AUTH_COOKIE_NAME, hashSecret } = await import('./auth-session.js')
const { attachWsHub } = await import('./ws-hub.js')
for (const userId of ['alice', 'bob']) {
  userIdBySecretHash.set(hashSecret(userId), userId)
}

/** The session cookie of a user in the fake database. */
function cookieFor(userId: string): string {
  return `${AUTH_COOKIE_NAME}=${userId}`
}

/** A hub on its own HTTP server, closed with every socket when the test ends. */
async function startHub(t: TestContext) {
  const server = createServer()
  const hub = attachWsHub(server)
  const sockets = new Set<Socket>()
  server.on('connection', (socket) => sockets.add(socket))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo

  t.after(async () => {
    beforeLookup = async () => {}
    hub.close()
    for (const socket of sockets) socket.destroy()
    server.close()
    await once(server, 'close')
  })

  /** Open a signed-in client. */
  async function open(userId: string, options: ClientOptions = {}) {
    const client = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
      ...options,
      headers: { Cookie: cookieFor(userId) },
    })
    await once(client, 'open')
    return client
  }

  /** Send a bare upgrade request for `target` and return the client's end of the connection. */
  function requestUpgrade(target: string, userId = 'alice'): Socket {
    const socket = connect(port, '127.0.0.1')
    socket.write(
      [
        `GET ${target} HTTP/1.1`,
        'Host: localhost',
        'Connection: Upgrade',
        'Upgrade: websocket',
        'Sec-WebSocket-Version: 13',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        `Cookie: ${cookieFor(userId)}`,
        '\r\n',
      ].join('\r\n'),
    )
    return socket
  }

  /** The server still accepts a new client and delivers to it. */
  async function assertStillServing(): Promise<void> {
    const client = await open('bob')
    const received = once(client, 'message')
    hub.broadcast('bob', { type: 'ping' })
    assert.deepEqual(JSON.parse(String((await received)[0])), { type: 'ping' })
  }

  return { server, hub, open, requestUpgrade, assertStillServing }
}

/** Everything the server sends on a connection until it closes it. */
async function readToEnd(socket: Socket): Promise<string> {
  let text = ''
  socket.setEncoding('utf8')
  socket.on('data', (chunk: string) => (text += chunk))
  await once(socket, 'close')
  return text
}

test('an event reaches every client of its user and nobody else', async (t) => {
  const { hub, open } = await startHub(t)
  const received: string[] = []
  const clients = {
    'alice phone': await open('alice'),
    'alice laptop': await open('alice'),
    bob: await open('bob'),
  }
  for (const [name, client] of Object.entries(clients)) {
    client.on('message', (data) => {
      received.push(`${name}: ${JSON.parse(String(data)).type}`)
    })
  }

  // Bob's own event comes last, so once it arrives an event sent to him by mistake would have too.
  const aliceDone = Promise.all([
    once(clients['alice phone'], 'message'),
    once(clients['alice laptop'], 'message'),
  ])
  const bobDone = once(clients.bob, 'message')
  hub.broadcast('alice', { type: 'account.changed' })
  hub.broadcast('bob', { type: 'ping' })
  await Promise.all([aliceDone, bobDone])

  assert.deepEqual(received.sort(), [
    'alice laptop: account.changed',
    'alice phone: account.changed',
    'bob: ping',
  ])
})

test('a connection without a live session is refused and closed', async (t) => {
  const { requestUpgrade } = await startHub(t)
  const answer = await readToEnd(requestUpgrade('/ws', 'nobody'))
  assert.match(answer, /^HTTP\/1\.1 401 /)
})

test('a connection is closed when its session cannot be checked', async (t) => {
  const { requestUpgrade, assertStillServing } = await startHub(t)
  beforeLookup = async () => {
    throw new Error('database unavailable')
  }
  assert.equal(await readToEnd(requestUpgrade('/ws')), '')

  beforeLookup = async () => {}
  await assertStillServing()
})

test('an upgrade request for any other address is refused and closed', async (t) => {
  const { requestUpgrade, assertStillServing } = await startHub(t)
  for (const target of ['/other', '/wsx', '//']) {
    const answer = await readToEnd(requestUpgrade(target))
    assert.match(answer, /^HTTP\/1\.1 404 /)
  }
  await assertStillServing()
})

test('a connection dropped during the session lookup leaves the server running', async (t) => {
  const { server, requestUpgrade, assertStillServing } = await startHub(t)
  let finishLookup = () => {}
  const lookupStarted = new Promise<void>((started) => {
    beforeLookup = () => {
      started()
      return new Promise((resolve) => (finishLookup = resolve))
    }
  })
  const accepted = once(server, 'connection')
  const client = requestUpgrade('/ws')
  const [serverSocket] = (await accepted) as [Socket]
  await lookupStarted

  // `once(…, 'close')` would reject on the socket's error and count as handling it.
  const closed = new Promise((resolve) => serverSocket.on('close', resolve))
  client.resetAndDestroy()
  await closed
  finishLookup()

  beforeLookup = async () => {}
  await assertStillServing()
})

test('a misbehaving client is disconnected and the server keeps running', async (t) => {
  const { requestUpgrade, assertStillServing } = await startHub(t)
  const client = requestUpgrade('/ws')
  await once(client, 'data')
  const closed = once(client, 'close')
  client.write(Buffer.from([0x81, 0x00]))
  client.end()
  await closed
  await assertStillServing()
})

test('a client that sends a large message is disconnected and the server keeps running', async (t) => {
  const { open, assertStillServing } = await startHub(t)
  const client = await open('alice')
  const closed = once(client, 'close')
  client.send('x'.repeat(2048))
  const [code] = await closed
  assert.equal(code, 1009)
  await assertStillServing()
})

test('the heartbeat keeps clients that answer and drops those that do not', async (t) => {
  mock.timers.enable({ apis: ['setInterval'] })
  t.after(() => mock.timers.reset())
  const { server, open, hub } = await startHub(t)
  const accepted = once(server, 'connection')
  const answering = await open('alice')
  const [answeringSocket] = (await accepted) as [Socket]
  const silent = await open('alice', { autoPong: false })

  // The next beat must come only after the server has read the first one's answer.
  const answered = once(answeringSocket, 'data')
  const silentPinged = once(silent, 'ping')
  mock.timers.tick(HEARTBEAT_MS)
  await Promise.all([answered, silentPinged])

  const dropped = once(silent, 'close')
  const pingedAgain = once(answering, 'ping')
  mock.timers.tick(HEARTBEAT_MS)
  await Promise.all([dropped, pingedAgain])

  const received = once(answering, 'message')
  hub.broadcast('alice', { type: 'ping' })
  await received
})
