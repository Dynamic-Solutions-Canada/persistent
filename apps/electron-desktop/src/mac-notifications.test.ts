/**
 * macOS takes a notification off screen once it is clicked, acted on or closed.
 * These pin that such a notification is reported closed (so the engine brings it
 * back) only after the engine has handled the action, and never when the engine
 * itself replaced or removed it.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { NotificationConstructorOptions } from 'electron'
import {
  MacNotifications,
  type NativeNotification,
} from './mac-notifications.js'
import type { PresentedAlarm } from './projection.js'

const alarm: PresentedAlarm = {
  occurrenceId: 'one',
  reminderId: 'reminder',
  title: 'Synthetic',
  body: 'Body',
  fireAtMs: 0,
  soundIntervalSeconds: 0,
  alarm: false,
  ongoing: true,
  canSilence: true,
  soundKind: 'notification',
  sound: null,
  nagSound: null,
  shadeProminence: 'INHERIT',
  escalated: false,
}

class Fake implements NativeNotification {
  listeners = new Map<string, (...args: unknown[]) => void>()
  shown = false
  closed = false
  constructor(readonly options: NotificationConstructorOptions) {}
  on(event: string, listener: (...args: unknown[]) => void): this {
    this.listeners.set(event, listener)
    return this
  }
  emit(event: string, ...args: unknown[]): void {
    this.listeners.get(event)?.(...args)
  }
  show(): void {
    this.shown = true
  }
  close(): void {
    this.closed = true
  }
}

function service(supported = true) {
  const created: Fake[] = []
  const closed: Array<[number, number]> = []
  const actions: Array<[number, string]> = []
  const notifications = new MacNotifications(
    () => {},
    (options) => {
      const fake = new Fake(options)
      created.push(fake)
      return fake
    },
    () => supported,
  )
  notifications.onClosed = (id, reason) => closed.push([id, reason])
  notifications.onAction = (id, action) => {
    actions.push([id, action])
  }
  return { notifications, created, closed, actions }
}

/** Let the action's promise chain settle. */
const settle = () => new Promise((resolve) => setImmediate(resolve))

test('buttons map to engine actions in order, and sound follows the alarm kind', async () => {
  const { notifications, created, actions } = service()
  const id = await notifications.show(alarm, 0, false, true)
  const [fake] = created
  assert.ok(fake?.shown)
  assert.deepEqual(
    fake.options.actions?.map((action) => action.text),
    ['Snooze', 'Done', 'De-escalate'],
  )
  assert.equal(fake.options.silent, false)
  fake.emit('action', {}, 1)
  await settle()
  assert.deepEqual(actions, [[id, 'done']])

  await notifications.show({ ...alarm, alarm: true }, 0, false, true)
  assert.equal(created[1]?.options.silent, true, 'alarms loop their own sound')
  await notifications.show(alarm, 0, false, false)
  assert.equal(created[2]?.options.silent, true, 'a quiet restore is silent')
})

test('the confirming step offers only Not yet and Confirm done', async () => {
  const { notifications, created } = service()
  await notifications.show(alarm, 0, true, false)
  assert.equal(created[0]?.options.body, 'Mark this done?')
  assert.deepEqual(
    created[0]?.options.actions?.map((action) => action.text),
    ['Not yet', 'Confirm done'],
  )
})

test('a clicked notification is reported closed after the action, so it returns', async () => {
  const { notifications, created, closed, actions } = service()
  let finish!: () => void
  notifications.onAction = (id, action) => {
    actions.push([id, action])
    return new Promise<void>((resolve) => (finish = resolve))
  }
  const id = await notifications.show(alarm, 0, false, false)
  created[0]?.emit('click')
  // macOS may also send close for the clicked notification; it must wait for the action.
  created[0]?.emit('close')
  await settle()
  assert.deepEqual(actions, [[id, 'default']])
  assert.deepEqual(closed, [], 'not reported while the engine still handles it')
  finish()
  await settle()
  assert.deepEqual(closed, [[id, 2]])
})

test('a notification the engine replaces or closes is never reported closed', async () => {
  const { notifications, created, closed } = service()
  notifications.onAction = async (id) => {
    // Two-step Done: the engine re-presents in place of the clicked one.
    await notifications.show(alarm, id, true, false)
  }
  const first = await notifications.show(alarm, 0, false, false)
  created[0]?.emit('action', {}, 1)
  await settle()
  assert.ok(created[0]?.closed)
  assert.deepEqual(closed, [])

  const second = created.length
  const id = await notifications.show(alarm, 0, false, false)
  await notifications.close(id)
  created[second]?.emit('close')
  assert.deepEqual(closed, [])
  assert.notEqual(first, id)
})

test('a notification the user closes is reported so the engine restores it', async () => {
  const { notifications, created, closed } = service()
  const id = await notifications.show(alarm, 0, false, false)
  created[0]?.emit('close')
  created[0]?.emit('close')
  assert.deepEqual(closed, [[id, 2]], 'reported once')
})

test('connect refuses when the system cannot show notifications', async () => {
  const { notifications } = service(false)
  await assert.rejects(notifications.connect())
})

test('a refused delivery is reported once and stops further attempts until turned on again', async () => {
  const { notifications, created, closed } = service()
  let unavailable = 0
  notifications.onUnavailable = () => unavailable++
  await notifications.show(alarm, 0, false, false)
  await notifications.show(alarm, 0, false, false)
  const refusal =
    'The operation couldn’t be completed. (UNErrorDomain error 1.)'
  created[0]?.emit('failed', {}, refusal)
  created[1]?.emit('failed', {}, refusal)
  assert.equal(unavailable, 1, 'one report, not one per notification')
  assert.deepEqual(closed, [], 'a refusal is not a dismissal to restore')
  await assert.rejects(notifications.show(alarm, 0, false, false))

  await notifications.connect()
  await notifications.show(alarm, 0, false, false)
  assert.equal(created.length, 3, 'turning notifications on again retries')
})

test('any other delivery failure is restored like a dismissal', async () => {
  const { notifications, created, closed } = service()
  let unavailable = 0
  notifications.onUnavailable = () => unavailable++
  const id = await notifications.show(alarm, 0, false, false)
  created[0]?.emit('failed', {}, 'Something else went wrong')
  assert.equal(unavailable, 0)
  assert.deepEqual(closed, [[id, 2]])
})
