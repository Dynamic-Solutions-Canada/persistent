/**
 * Snoozing a firing the device rang before the server tick marked it (issue 92).
 *
 * The device's alarm rings at the scheduled minute; the tick marks the firing
 * FIRED up to 30 seconds later. A snooze in that gap used to be dropped, and the
 * next sync rang the alarm again. These tests drive `snoozeOccurrence` against
 * an in-memory firing and record who is sent what.
 *
 * Pushes are observed where delivery looks up a person's devices: with FCM
 * configured and no devices registered, each push to someone is one lookup.
 */
import assert from 'node:assert/strict'
import { beforeEach, mock, test } from 'node:test'
import type { PrismaClient } from '../../generated/prisma/client.js'
import type { WsHub } from '../ws-hub.js'

process.env.DATABASE_URL ??= 'postgresql://localhost:5432/test'

const now = new Date('2026-12-21T14:00:10Z')
const due = new Date('2026-12-21T14:00:00Z')
const later = new Date('2026-12-21T15:00:00Z')

const reminder = {
  id: 'reminder',
  userId: 'owner',
  schedule: { kind: 'once' },
  title: 'Take pills',
  type: 'TODO',
  typeData: {},
  persistence: 'ALARM',
  details: null,
  hideCheckedItems: false,
  soundIntervalSeconds: null,
  shadeProminence: 'INHERIT',
  sounds: null,
  updatedAt: due,
}

type Firing = {
  status: string
  scheduledFor: Date
  firedAt: Date | null
  lastNotifiedAt: Date | null
  snoozedUntil: Date | null
}

let firing: Firing
let memberState: { snoozedUntil: Date | null } | null
/** Set to make the tick fire the firing just before the snooze writes. */
let tickWinsRace: boolean
const writes: Array<{ where: unknown; data: unknown }> = []
const pushes: string[] = []
const events: Array<{ userId: string; type: string }> = []

const row = () => ({
  id: 'firing',
  reminderId: 'reminder',
  userId: 'owner',
  ...firing,
  acknowledgedAt: null,
  acknowledgedByAgent: null,
  escalatedAt: null,
  escalationSilencedAt: null,
  supersededAt: null,
  checkedItems: [],
  reminder,
})

/** Whether a Prisma-style status filter (a value or `{ in }`) matches. */
function statusMatches(filter: unknown, status: string): boolean {
  if (typeof filter === 'string') return filter === status
  return (filter as { in: string[] }).in.includes(status)
}

const database = {
  reminderOccurrence: {
    findFirst: async () => row(),
    findUnique: async () => row(),
    findUniqueOrThrow: async () => row(),
    updateMany: async (args: {
      where: { status: unknown; scheduledFor?: { lte: Date } }
      data: Partial<Firing>
    }) => {
      if (tickWinsRace) {
        tickWinsRace = false
        firing = {
          ...firing,
          status: 'FIRED',
          firedAt: now,
          lastNotifiedAt: now,
        }
      }
      writes.push(args)
      if (!statusMatches(args.where.status, firing.status)) return { count: 0 }
      const lte = args.where.scheduledFor?.lte
      if (lte && firing.scheduledFor > lte) return { count: 0 }
      firing = { ...firing, ...args.data }
      return { count: 1 }
    },
  },
  recipientAlertState: {
    findUnique: async () => memberState,
    upsert: async (args: { update: { snoozedUntil: Date } }) => {
      memberState = { snoozedUntil: args.update.snoozedUntil }
      return {
        occurrenceId: 'firing',
        recipientId: 'member',
        snoozedUntil: memberState.snoozedUntil,
        escalatedAt: null,
        escalationSilencedAt: null,
        lastNotifiedAt: null,
      }
    },
  },
  reminderShare: { findMany: async () => [{ recipientId: 'member' }] },
  reminderAssignment: { findUnique: async () => null },
  pushSubscription: {
    findMany: async (args: { where: { userId: string } }) => {
      pushes.push(args.where.userId)
      return []
    },
  },
}
;(globalThis as unknown as { prisma: PrismaClient }).prisma =
  database as unknown as PrismaClient

const { env } = await import('../env.js')
env.FCM_PROJECT_ID = 'test'
env.FCM_SERVICE_ACCOUNT_FILE = '/nonexistent'
const { setHub } = await import('../realtime.js')
setHub({
  broadcast: (userId: string, event: { type: string }) => {
    events.push({ userId, type: event.type })
  },
} as unknown as WsHub)
const { snoozeOccurrence } = await import('./occurrence-actions.js')

/** Snooze the firing for `actor` for ten minutes, at the test's `now`. */
async function snooze(actor: string) {
  mock.timers.enable({ apis: ['Date'], now })
  try {
    return await snoozeOccurrence(actor, 'firing', { minutes: 10 })
  } finally {
    mock.timers.reset()
  }
}

const pushesTo = (userId: string) => pushes.filter((id) => id === userId).length
const eventsTo = (userId: string, type: string) =>
  events.filter((event) => event.userId === userId && event.type === type)
    .length

beforeEach(() => {
  firing = {
    status: 'PENDING',
    scheduledFor: due,
    firedAt: null,
    lastNotifiedAt: null,
    snoozedUntil: null,
  }
  memberState = null
  tickWinsRace = false
  writes.length = 0
  pushes.length = 0
  events.length = 0
})

test('the owner snoozes a due firing before the tick marks it', async () => {
  const { occurrence } = await snooze('owner')

  // One write, straight from PENDING to SNOOZED, fired at its scheduled time.
  assert.equal(writes.length, 1)
  assert.equal(firing.status, 'SNOOZED')
  assert.equal(firing.firedAt?.getTime(), due.getTime())
  assert.equal(firing.lastNotifiedAt?.getTime(), due.getTime())
  assert.equal(occurrence.status, 'SNOOZED')
  assert.equal(
    occurrence.snoozedUntil,
    new Date(now.getTime() + 10 * 60_000).toISOString(),
  )

  // The owner is only told to stop it; the member is told it came due.
  assert.equal(pushesTo('owner'), 1)
  assert.equal(eventsTo('owner', 'occurrence.fired'), 0)
  assert.equal(eventsTo('owner', 'dismiss'), 1)
  // The fire push, then the shared-change sync nudge (one alone would be 1).
  assert.equal(pushesTo('member'), 2)
  assert.ok(eventsTo('member', 'reminder.changed') >= 1)
})

test('a nagging firing snoozes without telling anyone it came due', async () => {
  firing = { ...firing, status: 'FIRED', firedAt: due, lastNotifiedAt: due }
  const { occurrence } = await snooze('owner')

  assert.equal(occurrence.status, 'SNOOZED')
  assert.equal(pushesTo('owner'), 1)
  assert.equal(pushesTo('member'), 0)
})

test('when the tick fires it first, the snooze applies to the fired firing', async () => {
  tickWinsRace = true
  const { occurrence } = await snooze('owner')

  assert.equal(occurrence.status, 'SNOOZED')
  // The tick's fire time stands, and the tick already told the member.
  assert.equal(firing.firedAt?.getTime(), now.getTime())
  assert.equal(pushesTo('member'), 0)
})

test('a firing that is not due yet is left alone', async () => {
  firing = { ...firing, scheduledFor: later }
  const { occurrence } = await snooze('owner')

  assert.equal(occurrence.status, 'PENDING')
  assert.equal(writes.length, 0)
  assert.equal(pushes.length, 0)
  assert.equal(events.length, 0)
})

test('a finished firing is left alone', async () => {
  firing = { ...firing, status: 'ACKNOWLEDGED', firedAt: due }
  const { occurrence } = await snooze('owner')

  assert.equal(occurrence.status, 'ACKNOWLEDGED')
  assert.equal(writes.length, 0)
  assert.equal(pushes.length, 0)
})

test('a member snoozes a due firing before the tick marks it', async () => {
  const { occurrence } = await snooze('member')

  // The shared firing is fired for everyone; the snooze is the member's own.
  assert.equal(firing.status, 'FIRED')
  assert.equal(firing.firedAt?.getTime(), due.getTime())
  assert.equal(firing.snoozedUntil, null)
  assert.equal(occurrence.status, 'SNOOZED')

  // The owner is told it came due. The member gets only their own dismiss and
  // the shared-change sync nudge, never a fire push.
  assert.equal(eventsTo('owner', 'occurrence.fired'), 1)
  assert.equal(pushesTo('owner'), 1)
  assert.equal(pushesTo('member'), 2)
})
