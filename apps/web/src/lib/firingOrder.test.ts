import test from 'node:test'
import assert from 'node:assert/strict'
import type { Occurrence, OccurrenceStatus } from '@persistent/shared'
import {
  compareFirings,
  compareListFirings,
  type ListFiring,
} from './firingOrder.js'

function firing(
  id: string,
  lastNotifiedAt: string | null,
  status: OccurrenceStatus = 'FIRED',
): Occurrence {
  // scheduledFor deliberately differs, so a test that passes by reading the wrong
  // field would order things backwards.
  return {
    id,
    status,
    lastNotifiedAt,
    firedAt: lastNotifiedAt,
    scheduledFor: '2020-01-01T00:00:00.000Z',
  } as Occurrence
}

function order(occurrences: Occurrence[]): string[] {
  return [...occurrences].sort(compareFirings).map((o) => o.id)
}

test('the most recently fired firing comes first', () => {
  const old = firing('old', '2026-08-01T09:00:00.000Z')
  const fresh = firing('fresh', '2026-08-01T17:00:00.000Z')
  assert.deepEqual(order([old, fresh]), ['fresh', 'old'])
  assert.deepEqual(order([fresh, old]), ['fresh', 'old'])
})

test('an escalation outranks a newer ordinary firing', () => {
  // Escalation is the one case where urgency beats recency: it is ringing now.
  const escalated = firing('escalated', '2026-08-01T09:00:00.000Z', 'ESCALATED')
  const fresh = firing('fresh', '2026-08-01T17:00:00.000Z')
  assert.deepEqual(order([fresh, escalated]), ['escalated', 'fresh'])
})

test('escalations are themselves ordered most recent first', () => {
  const older = firing('older', '2026-08-01T09:00:00.000Z', 'ESCALATED')
  const newer = firing('newer', '2026-08-01T12:00:00.000Z', 'ESCALATED')
  assert.deepEqual(order([older, newer]), ['newer', 'older'])
})

test('a revived snooze sorts by when it came back, not its first fire', () => {
  // The sweep keeps firedAt anchored to the first fire (the escalation backstop
  // depends on it) and stamps lastNotifiedAt instead. Ordering must follow the
  // stamp, or a snooze that just reappeared sits below things older than it.
  const revived = {
    id: 'revived',
    status: 'FIRED',
    firedAt: '2026-08-01T09:00:00.000Z',
    lastNotifiedAt: '2026-08-01T17:00:00.000Z',
    scheduledFor: '2026-08-01T09:00:00.000Z',
  } as Occurrence
  const midday = firing('midday', '2026-08-01T12:00:00.000Z')
  assert.deepEqual(order([revived, midday]), ['revived', 'midday'])
})

test('a row with no timestamps at all still sorts', () => {
  // Rows written before lastNotifiedAt existed, and anything not yet fired: these
  // must fall back rather than land at NaN and freeze the comparator.
  const bare = {
    id: 'bare',
    status: 'FIRED',
    scheduledFor: '2020-01-01T00:00:00.000Z',
  } as Occurrence
  const fired = firing('fired', '2026-08-01T09:00:00.000Z')
  assert.deepEqual(order([bare, fired]), ['fired', 'bare'])
})

/** A list firing: one firing plus the reminder fields the list order reads. */
function listFiring(
  id: string,
  lastNotifiedAt: string,
  updatedAt: string,
  schedule: 'none' | 'daily' = 'daily',
  status: OccurrenceStatus = 'FIRED',
): ListFiring & { id: string } {
  return {
    id,
    occurrence: firing(id, lastNotifiedAt, status),
    reminder: {
      updatedAt,
      schedule: { kind: schedule, timesOfDay: [] },
    } as unknown as ListFiring['reminder'],
  }
}

function listOrder(items: (ListFiring & { id: string })[]): string[] {
  return [...items].sort(compareListFirings).map((item) => item.id)
}

test('editing a reminder with no date brings its firing back to the top', () => {
  // The issue's own case: two unscheduled to-dos, then an item added to the older.
  const older = listFiring(
    'older',
    '2026-08-01T09:00:00.000Z',
    '2026-08-01T18:00:00.000Z',
    'none',
  )
  const newer = listFiring(
    'newer',
    '2026-08-01T12:00:00.000Z',
    '2026-08-01T12:00:00.000Z',
    'none',
  )
  assert.deepEqual(listOrder([newer, older]), ['older', 'newer'])
})

test('an unscheduled edit also outranks a timed firing that appeared before it', () => {
  const timed = listFiring(
    'timed',
    '2026-08-01T12:00:00.000Z',
    '2026-07-01T00:00:00.000Z',
  )
  const edited = listFiring(
    'edited',
    '2026-08-01T09:00:00.000Z',
    '2026-08-01T13:00:00.000Z',
    'none',
  )
  assert.deepEqual(listOrder([timed, edited]), ['edited', 'timed'])
})

test('editing a timed reminder does not move its firing past a newer one', () => {
  // Only a no-date reminder's edit counts as it appearing again.
  const older = listFiring(
    'older',
    '2026-08-01T09:00:00.000Z',
    '2026-08-01T18:00:00.000Z',
  )
  const newer = listFiring(
    'newer',
    '2026-08-01T12:00:00.000Z',
    '2026-07-01T00:00:00.000Z',
  )
  assert.deepEqual(listOrder([older, newer]), ['newer', 'older'])
})

test('firings from the same minute put the last-edited reminder first', () => {
  // The scheduler stamps each firing of a tick a few milliseconds apart.
  const firstStamped = listFiring(
    'first-stamped',
    '2026-08-01T09:00:00.120Z',
    '2026-07-20T00:00:00.000Z',
  )
  const lastStamped = listFiring(
    'last-stamped',
    '2026-08-01T09:00:00.480Z',
    '2026-07-02T00:00:00.000Z',
  )
  assert.deepEqual(listOrder([lastStamped, firstStamped]), [
    'first-stamped',
    'last-stamped',
  ])
})

test('an escalation still leads the list whatever was edited', () => {
  const escalated = listFiring(
    'escalated',
    '2026-08-01T09:00:00.000Z',
    '2026-07-01T00:00:00.000Z',
    'daily',
    'ESCALATED',
  )
  const edited = listFiring(
    'edited',
    '2026-08-01T09:00:00.000Z',
    '2026-08-01T20:00:00.000Z',
    'none',
  )
  assert.deepEqual(listOrder([edited, escalated]), ['escalated', 'edited'])
})
