import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import {
  MutationObserver,
  QueryClient,
  onlineManager,
} from '@tanstack/react-query'
import { queryClient, queryKeys } from './queryClient.js'
import { sendOrQueue } from './sendOrQueue.js'
import { setToastHandler } from './toast.js'

const previousNavigator = Object.getOwnPropertyDescriptor(
  globalThis,
  'navigator',
)
let client: QueryClient

/** Set what the device reports and what the last session check found. */
function connection(network: boolean, sessionOffline: boolean) {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { onLine: network },
  })
  client.setQueryData(queryKeys.auth, { user: null, offline: sessionOffline })
}

/** Start a write through a real mutation, as the editor's hooks do. */
function write(variables: object, request: () => Promise<string>) {
  const observer = new MutationObserver<string, Error, object>(client, {
    mutationFn: request,
  })
  return sendOrQueue(client, variables, (input) => observer.mutate(input))
}

beforeEach(() => {
  client = new QueryClient()
  client.mount()
})

afterEach(() => {
  client.unmount()
  client.clear()
  onlineManager.setOnline(true)
  if (previousNavigator)
    Object.defineProperty(globalThis, 'navigator', previousNavigator)
  else Reflect.deleteProperty(globalThis, 'navigator')
})

test('a confirmed session returns the server result or its failure', async () => {
  connection(true, false)
  onlineManager.setOnline(true)
  assert.deepEqual(await write({}, async () => 'saved'), {
    queued: false,
    result: 'saved',
  })
  await assert.rejects(
    write({}, async () => {
      throw new Error('conflict')
    }),
    /conflict/,
  )
})

for (const [name, network, sessionOffline] of [
  ['the server is down but the network is up', true, true],
  ['the device has no network', false, false],
] as const)
  test(`a write is queued when ${name}, and is sent once on reconnect`, async () => {
    connection(network, sessionOffline)
    onlineManager.setOnline(false)
    let sent = 0
    const outcome = await write({}, async () => {
      sent++
      return 'saved'
    })
    assert.deepEqual(outcome, { queued: true })
    assert.equal(sent, 0)

    onlineManager.setOnline(true)
    await client.resumePausedMutations()
    assert.equal(sent, 1)
  })

test('a write held by a running session check is queued only once that check ends offline', async () => {
  connection(true, false)
  onlineManager.setOnline(false)
  let settled = false
  const outcome = write({}, async () => 'saved').finally(() => {
    settled = true
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(settled, false)

  connection(true, true)
  assert.deepEqual(await outcome, { queued: true })
})

test('a request already sent still reports its failure when the session goes offline', async () => {
  connection(true, false)
  onlineManager.setOnline(true)
  const request = Promise.withResolvers<string>()
  const started = Promise.withResolvers<void>()
  const outcome = write({}, () => {
    started.resolve()
    return request.promise
  })
  const rejected = assert.rejects(outcome, /unreachable/)
  await started.promise

  onlineManager.setOnline(false)
  connection(true, true)
  await new Promise((resolve) => setImmediate(resolve))
  request.reject(new Error('unreachable'))
  await rejected
})

test('another queued write is not mistaken for this one', async () => {
  connection(true, true)
  onlineManager.setOnline(false)
  await write({ title: 'same' }, async () => 'first')

  onlineManager.setOnline(true)
  assert.deepEqual(await write({ title: 'same' }, async () => 'second'), {
    queued: false,
    result: 'second',
  })
})

test('the shared error toast is skipped only while a form waits for the write', async (context) => {
  // The app's own client, whose mutation cache raises the toast.
  client = queryClient
  client.mount()
  const toasts: string[] = []
  setToastHandler((message) => toasts.push(message))
  context.after(() => setToastHandler(null))
  const fail = async () => {
    throw new Error('refused')
  }

  connection(true, false)
  onlineManager.setOnline(true)
  await assert.rejects(write({}, fail), /refused/)
  assert.deepEqual(toasts, [])

  // Nothing shows the failure of a plain write, or of one that was queued earlier.
  const plain = new MutationObserver(client, { mutationFn: fail })
  await assert.rejects(plain.mutate(), /refused/)
  assert.deepEqual(toasts, ['refused'])

  connection(true, true)
  onlineManager.setOnline(false)
  assert.deepEqual(await write({}, fail), { queued: true })
  onlineManager.setOnline(true)
  await client.resumePausedMutations()
  assert.deepEqual(toasts, ['refused', 'refused'])
})
