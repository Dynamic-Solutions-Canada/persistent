import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseCivilDate } from '@persistent/shared'
import {
  calendarDateIn,
  civilDayIn,
  instantAt,
  timeOfDayIn,
  zonesKeepSameClock,
} from './zonedTime.js'

/**
 * The same table as `apps/api/src/lib/schedule-expand.test.ts`: the server arms
 * alarms at these instants, so the preview must predict exactly them.
 */
const ZONE_FIXTURES = [
  // The issue #57 reminder, in each of its two zones.
  {
    zone: 'Africa/Lagos',
    date: '2026-12-14',
    time: '14:36',
    utc: '2026-12-14T13:36:00.000Z',
  },
  {
    zone: 'America/Toronto',
    date: '2026-12-14',
    time: '14:36',
    utc: '2026-12-14T19:36:00.000Z',
  },
  // Skipped by the spring change: moves forward to 3:30 EDT.
  {
    zone: 'America/Toronto',
    date: '2026-03-08',
    time: '02:30',
    utc: '2026-03-08T07:30:00.000Z',
  },
  // Repeated by the autumn change: the first (EDT) 1:30.
  {
    zone: 'America/Toronto',
    date: '2026-11-01',
    time: '01:30',
    utc: '2026-11-01T05:30:00.000Z',
  },
] as const

test('clock times become the instants the server fires at', () => {
  for (const fixture of ZONE_FIXTURES) {
    const instant = instantAt(
      parseCivilDate(fixture.date)!,
      fixture.time,
      fixture.zone,
    )
    assert.equal(instant?.toISOString(), fixture.utc, JSON.stringify(fixture))
  }
})

test('a malformed time has no instant', () => {
  assert.equal(
    instantAt({ year: 2026, month: 12, day: 14 }, '2pm', 'Africa/Lagos'),
    null,
  )
})

test('today and now are read on the given zone, not the device clock', () => {
  // 2:45 AM in Toronto is 8:45 AM in Lagos, the moment in the issue's screenshot.
  const moment = new Date('2026-12-14T07:45:00Z')
  assert.equal(timeOfDayIn(moment, 'Africa/Lagos'), '08:45')
  assert.equal(timeOfDayIn(moment, 'America/Toronto'), '02:45')

  // Just before midnight in Toronto is already tomorrow in Lagos.
  const lateEvening = new Date('2026-12-15T04:30:00Z')
  assert.equal(calendarDateIn(lateEvening, 'America/Toronto'), '2026-12-14')
  assert.equal(calendarDateIn(lateEvening, 'Africa/Lagos'), '2026-12-15')
  assert.deepEqual(civilDayIn(lateEvening, 'Africa/Lagos'), {
    year: 2026,
    month: 12,
    day: 15,
  })
})

test('zones are compared by their clocks, not their names', () => {
  const now = new Date('2026-12-14T12:00:00Z')
  assert.equal(
    zonesKeepSameClock('America/Toronto', 'America/Toronto', now),
    true,
  )
  // Different names, one clock all year.
  assert.equal(
    zonesKeepSameClock('America/Toronto', 'America/New_York', now),
    true,
  )
  // An alias a browser may report.
  assert.equal(zonesKeepSameClock('Asia/Calcutta', 'Asia/Kolkata', now), true)
  assert.equal(
    zonesKeepSameClock('America/Toronto', 'Africa/Lagos', now),
    false,
  )
  // Same offset in winter, apart in summer: still different clocks.
  assert.equal(
    zonesKeepSameClock('America/Phoenix', 'America/Denver', now),
    false,
  )
  assert.equal(zonesKeepSameClock('America/Toronto', 'Not/AZone', now), false)
})
