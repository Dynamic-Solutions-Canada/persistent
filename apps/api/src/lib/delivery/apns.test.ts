import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http2'
import { createServer as createTcpServer, type Socket } from 'node:net'
import type { AddressInfo } from 'node:net'
import { apnsMessage, apnsReason, classifyApns } from './apns-message.js'

process.env.DATABASE_URL ??= 'postgresql://localhost:5432/test'
const { sendApns } = await import('./apns-push.js')

test('every reminder event is a silent wake that carries no reminder text', () => {
  for (const type of [
    'fire',
    'escalate',
    'dismiss',
    'sync',
    'silence',
  ] as const) {
    const message = apnsMessage(
      { type, occurrenceId: 'o', title: 'Take pills', body: '2 x 20 mg' },
      'en-US',
    )
    assert.deepEqual(JSON.parse(message.body), {
      aps: { 'content-available': 1 },
    })
    assert.equal(message.headers['apns-push-type'], 'background')
    assert.equal(message.headers['apns-priority'], '5')
  }
})

test('a request is an alert in the language of the device, opening Current', () => {
  const message = apnsMessage(
    {
      type: 'request',
      requestKind: 'share',
      fromName: 'Sam',
      reminderTitle: 'Water the plants',
    },
    'de-DE',
  )
  const body = JSON.parse(message.body)
  assert.equal(message.headers['apns-push-type'], 'alert')
  assert.match(body.aps.alert.title, /Sam/)
  assert.notEqual(
    body.aps.alert.title,
    JSON.parse(
      apnsMessage(
        { type: 'request', requestKind: 'share', fromName: 'Sam' },
        'en-US',
      ).body,
    ).aps.alert.title,
  )
  assert.equal(body.aps.alert.body, 'Water the plants')
  assert.equal(body.path, '/')
})

test('only a dead or foreign token is dropped', () => {
  assert.equal(classifyApns(200), 'ok')
  assert.equal(classifyApns(410, 'Unregistered'), 'prune')
  assert.equal(classifyApns(400, 'BadDeviceToken'), 'prune')
  assert.equal(classifyApns(400, 'DeviceTokenNotForTopic'), 'prune')
  // Our own mistakes and outages must never forget a device.
  assert.equal(classifyApns(400, 'BadTopic'), 'fail')
  assert.equal(classifyApns(403, 'InvalidProviderToken'), 'fail')
  assert.equal(classifyApns(403, 'ExpiredProviderToken'), 'tokenRefresh')
  assert.equal(classifyApns(429, 'TooManyRequests'), 'fail')
  assert.equal(classifyApns(0), 'fail')
})

test('a reason is logged only when it is one of Apple’s plain codes', () => {
  assert.equal(apnsReason('{"reason":"BadDeviceToken"}'), 'BadDeviceToken')
  assert.equal(apnsReason('{"reason":"token abc123 is bad"}'), undefined)
  assert.equal(apnsReason(''), undefined)
})

test('a message reaches the server over HTTP/2 with its headers, and the answer comes back', async () => {
  const seen: Array<Record<string, unknown>> = []
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      seen.push({ ...request.headers, body })
      const dead = request.url?.endsWith('/dead')
      response.writeHead(dead ? 410 : 200)
      response.end(dead ? '{"reason":"Unregistered"}' : '')
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const message = apnsMessage({ type: 'sync' }, 'en-US')

  assert.equal((await sendApns(host, 'abc', message, 'jwt')).status, 200)
  assert.deepEqual(await sendApns(host, 'dead', message, 'jwt'), {
    status: 410,
    reason: 'Unregistered',
  })
  assert.equal(seen[0]![':path'], '/3/device/abc')
  assert.equal(seen[0]!.authorization, 'bearer jwt')
  assert.equal(seen[0]!['apns-topic'], 'ca.dynamicsolutions.persistent')
  assert.equal(seen[0]!.body, message.body)
  server.close()
})

test('a connection that never answers is given up, and the next send opens another', async () => {
  const sockets: Socket[] = []
  const server = createTcpServer((socket) => sockets.push(socket))
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const message = apnsMessage({ type: 'sync' }, 'en-US')
  assert.equal((await sendApns(host, 'abc', message, 'jwt', 50)).status, 0)
  assert.equal((await sendApns(host, 'abc', message, 'jwt', 50)).status, 0)
  assert.equal(sockets.length, 2)
  for (const socket of sockets) socket.destroy()
  server.close()
})

test('an unreachable service is reported as no answer, not an exception', async () => {
  const result = await sendApns(
    'http://127.0.0.1:1',
    'abc',
    apnsMessage({ type: 'sync' }, 'en-US'),
    'jwt',
  )
  assert.equal(result.status, 0)
})
