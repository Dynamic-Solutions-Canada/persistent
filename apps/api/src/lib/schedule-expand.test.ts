import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DateTime } from 'luxon'
import {
  expandSchedule,
  expandScheduleFirings,
  NEXT_FIRE_HORIZON_MS,
} from './schedule-expand.js'
import type { Schedule } from '@persistent/shared'

const TZ = 'America/Toronto'

test('a shared firing is one instant displayed in each participant time zone', () => {
  const schedule: Schedule = { kind: 'daily', timesOfDay: ['09:00'] }
  const next = (from: string) =>
    expandSchedule({
      schedule,
      startDate: '2026-03-01',
      endDate: null,
      timeZone: TZ,
      from: new Date(from),
      to: new Date('2026-04-01T00:00:00.000Z'),
      maxResults: 1,
    })[0]!

  const beforeTorontoDst = next('2026-03-07T00:00:00.000Z')
  const afterTorontoDst = next('2026-03-09T00:00:00.000Z')
  assert.equal(
    DateTime.fromJSDate(beforeTorontoDst, { zone: TZ }).toFormat('HH:mm'),
    '09:00',
  )
  assert.equal(
    DateTime.fromJSDate(beforeTorontoDst, { zone: 'Europe/London' }).toFormat(
      'HH:mm',
    ),
    '14:00',
  )
  assert.equal(
    DateTime.fromJSDate(afterTorontoDst, { zone: TZ }).toFormat('HH:mm'),
    '09:00',
  )
  assert.equal(
    DateTime.fromJSDate(afterTorontoDst, { zone: 'Europe/London' }).toFormat(
      'HH:mm',
    ),
    '13:00',
  )
})

test('next-fire expansion sorts a day before applying its result limit', () => {
  const dates = expandSchedule({
    schedule: { kind: 'daily', timesOfDay: ['18:00', '08:00'] },
    startDate: '2026-06-01',
    endDate: null,
    timeZone: TZ,
    from: new Date('2026-06-01T00:00:00.000Z'),
    to: new Date('2026-06-03T00:00:00.000Z'),
    maxResults: 1,
  })
  assert.equal(
    DateTime.fromJSDate(dates[0]!, { zone: TZ }).toFormat('HH:mm'),
    '08:00',
  )
  assert.equal(dates.length, 1)
})

function window(fromIso: string, toIso: string) {
  return {
    from: DateTime.fromISO(fromIso, { zone: TZ }).toJSDate(),
    to: DateTime.fromISO(toIso, { zone: TZ }).toJSDate(),
  }
}

function localTimes(dates: Date[]): string[] {
  return dates.map((d) =>
    DateTime.fromJSDate(d, { zone: TZ }).toFormat('yyyy-MM-dd HH:mm'),
  )
}

test('daily schedule fires once per day at the local time', () => {
  const schedule: Schedule = { kind: 'daily', timesOfDay: ['08:00'] }
  const dates = expandSchedule({
    schedule,
    startDate: '2026-06-01',
    endDate: null,
    timeZone: TZ,
    ...window('2026-06-01T00:00', '2026-06-04T00:00'),
  })
  assert.deepEqual(localTimes(dates), [
    '2026-06-01 08:00',
    '2026-06-02 08:00',
    '2026-06-03 08:00',
  ])
})

test('daily with skipWeekends drops Saturday and Sunday', () => {
  // 2026-06-05 is a Friday; 06-06 Sat, 06-07 Sun, 06-08 Mon.
  const schedule: Schedule = {
    kind: 'daily',
    timesOfDay: ['09:00'],
    skipWeekends: true,
  }
  const dates = expandSchedule({
    schedule,
    startDate: '2026-06-05',
    endDate: null,
    timeZone: TZ,
    ...window('2026-06-05T00:00', '2026-06-09T00:00'),
  })
  assert.deepEqual(localTimes(dates), ['2026-06-05 09:00', '2026-06-08 09:00'])
})

test('weekly fires only on selected weekdays', () => {
  // Mondays (1) and Thursdays (4) in our 0=Sun..6=Sat scheme.
  const schedule: Schedule = {
    kind: 'weekly',
    timesOfDay: ['07:30'],
    daysOfWeek: [1, 4],
  }
  const dates = expandSchedule({
    schedule,
    startDate: '2026-06-01',
    endDate: null,
    timeZone: TZ,
    ...window('2026-06-01T00:00', '2026-06-08T00:00'),
  })
  // Week of Jun 1 (Mon) .. Jun 7 (Sun): Mon Jun 1, Thu Jun 4.
  assert.deepEqual(localTimes(dates), ['2026-06-01 07:30', '2026-06-04 07:30'])
})

test('interval fires every N days from the start date', () => {
  const schedule: Schedule = {
    kind: 'interval',
    timesOfDay: ['12:00'],
    everyNDays: 3,
  }
  const dates = expandSchedule({
    schedule,
    startDate: '2026-06-01',
    endDate: null,
    timeZone: TZ,
    ...window('2026-06-01T00:00', '2026-06-10T00:00'),
  })
  assert.deepEqual(localTimes(dates), [
    '2026-06-01 12:00',
    '2026-06-04 12:00',
    '2026-06-07 12:00',
  ])
})

test('once fires a single time on the start date and never again', () => {
  const schedule: Schedule = { kind: 'once', timesOfDay: ['15:45'] }
  const dates = expandSchedule({
    schedule,
    startDate: '2026-06-02',
    endDate: null,
    timeZone: TZ,
    ...window('2026-06-01T00:00', '2026-06-30T00:00'),
  })
  assert.deepEqual(localTimes(dates), ['2026-06-02 15:45'])
})

test('once whose time already passed is included when the window reaches back to it', () => {
  // Mirrors how materializeReminder back-fills a one-shot: with `from` set before
  // the (already-past) instant, expansion still returns it so the tick can fire it.
  const schedule: Schedule = { kind: 'once', timesOfDay: ['09:00'] }
  const dates = expandSchedule({
    schedule,
    startDate: '2026-06-02',
    endDate: null,
    timeZone: TZ,
    // "now" is 09:05, five minutes after the instant; the back-reaching `from` keeps it.
    ...window('2026-06-01T09:05', '2026-06-04T09:05'),
  })
  assert.deepEqual(localTimes(dates), ['2026-06-02 09:00'])
})

test('once strictly before the window lower bound is dropped', () => {
  const schedule: Schedule = { kind: 'once', timesOfDay: ['09:00'] }
  const dates = expandSchedule({
    schedule,
    startDate: '2026-06-02',
    endDate: null,
    timeZone: TZ,
    ...window('2026-06-02T09:01', '2026-06-04T09:01'),
  })
  assert.deepEqual(localTimes(dates), [])
})

test('multiple times-of-day expand per active day', () => {
  const schedule: Schedule = { kind: 'daily', timesOfDay: ['08:00', '20:00'] }
  const dates = expandSchedule({
    schedule,
    startDate: '2026-06-01',
    endDate: '2026-06-01',
    timeZone: TZ,
    ...window('2026-06-01T00:00', '2026-06-02T00:00'),
  })
  assert.deepEqual(localTimes(dates), ['2026-06-01 08:00', '2026-06-01 20:00'])
})

test('spring-forward DST day keeps the wall-clock time', () => {
  // DST begins 2026-03-08 in Toronto (clocks jump 02:00 -> 03:00).
  const schedule: Schedule = { kind: 'daily', timesOfDay: ['09:00'] }
  const dates = expandSchedule({
    schedule,
    startDate: '2026-03-07',
    endDate: null,
    timeZone: TZ,
    ...window('2026-03-07T00:00', '2026-03-10T00:00'),
  })
  assert.deepEqual(localTimes(dates), [
    '2026-03-07 09:00',
    '2026-03-08 09:00',
    '2026-03-09 09:00',
  ])
})

// --- Monthly -----------------------------------------------------------------

test('monthly fires on the named day of each month', () => {
  const schedule: Schedule = {
    kind: 'monthly',
    timesOfDay: ['09:00'],
    daysOfMonth: [1],
  }
  const dates = expandSchedule({
    schedule,
    startDate: '2026-06-15',
    endDate: null,
    timeZone: TZ,
    ...window('2026-06-15T00:00', '2026-09-02T00:00'),
  })
  assert.deepEqual(localTimes(dates), [
    '2026-07-01 09:00',
    '2026-08-01 09:00',
    '2026-09-01 09:00',
  ])
})

test('monthly honors several days of the month', () => {
  const schedule: Schedule = {
    kind: 'monthly',
    timesOfDay: ['09:00'],
    daysOfMonth: [1, 15],
  }
  const dates = expandSchedule({
    schedule,
    startDate: '2026-06-01',
    endDate: null,
    timeZone: TZ,
    ...window('2026-06-01T00:00', '2026-07-02T00:00'),
  })
  assert.deepEqual(localTimes(dates), [
    '2026-06-01 09:00',
    '2026-06-15 09:00',
    '2026-07-01 09:00',
  ])
})

test('a day the month does not have is skipped, never clamped back onto the last day', () => {
  // "The 31st" means the 31st. February has none, so February simply doesn't fire:
  // clamping onto the 28th would ring on a day the user never picked.
  const schedule: Schedule = {
    kind: 'monthly',
    timesOfDay: ['09:00'],
    daysOfMonth: [31],
  }
  const dates = expandSchedule({
    schedule,
    startDate: '2026-01-01',
    endDate: null,
    timeZone: TZ,
    ...window('2026-01-01T00:00', '2026-04-01T00:00'),
  })
  assert.deepEqual(localTimes(dates), ['2026-01-31 09:00', '2026-03-31 09:00'])
})

test("lastDayOfMonth tracks each month's real length", () => {
  const schedule: Schedule = {
    kind: 'monthly',
    timesOfDay: ['18:00'],
    lastDayOfMonth: true,
  }
  const dates = expandSchedule({
    schedule,
    startDate: '2026-01-01',
    endDate: null,
    timeZone: TZ,
    ...window('2026-01-01T00:00', '2026-05-01T00:00'),
  })
  assert.deepEqual(localTimes(dates), [
    '2026-01-31 18:00',
    '2026-02-28 18:00',
    '2026-03-31 18:00',
    '2026-04-30 18:00',
  ])
})

test('lastDayOfMonth is additive with named days and never double-fires', () => {
  // The 30th IS April's last day: the two rules coincide and must yield one firing.
  const schedule: Schedule = {
    kind: 'monthly',
    timesOfDay: ['09:00'],
    daysOfMonth: [30],
    lastDayOfMonth: true,
  }
  const dates = expandSchedule({
    schedule,
    startDate: '2026-04-01',
    endDate: null,
    timeZone: TZ,
    ...window('2026-04-01T00:00', '2026-05-01T00:00'),
  })
  assert.deepEqual(localTimes(dates), ['2026-04-30 09:00'])
})

test('monthly respects the end date', () => {
  const schedule: Schedule = {
    kind: 'monthly',
    timesOfDay: ['09:00'],
    daysOfMonth: [1],
  }
  const dates = expandSchedule({
    schedule,
    startDate: '2026-06-01',
    endDate: '2026-07-15',
    timeZone: TZ,
    ...window('2026-06-01T00:00', '2026-09-01T00:00'),
  })
  assert.deepEqual(localTimes(dates), ['2026-06-01 09:00', '2026-07-01 09:00'])
})

test('a long interval finds its next firing years away within the next-fire horizon', () => {
  const now = new Date('2026-06-01T12:00:00.000Z')
  const [next] = expandSchedule({
    schedule: { kind: 'yearly', every: 5, timesOfDay: ['09:00'] },
    startDate: '2024-02-29',
    endDate: null,
    timeZone: TZ,
    from: now,
    to: new Date(now.getTime() + NEXT_FIRE_HORIZON_MS),
    maxResults: 1,
  })
  // 2029 and 2034 have no Feb 29; 2044 is the next leap year in the cycle.
  assert.equal(
    DateTime.fromJSDate(next!, { zone: TZ }).toISO({
      suppressMilliseconds: true,
    }),
    '2044-02-29T09:00:00-05:00',
  )
})

test('every 2 weeks expands in the user zone across a window', () => {
  const instants = expandSchedule({
    schedule: {
      kind: 'weekly',
      every: 2,
      weekStart: 0,
      daysOfWeek: [2],
      timesOfDay: ['08:30'],
    },
    startDate: '2026-01-04',
    endDate: null,
    timeZone: TZ,
    from: new Date('2026-01-01T00:00:00.000Z'),
    to: new Date('2026-02-01T00:00:00.000Z'),
  })
  assert.deepEqual(
    instants.map((d) => DateTime.fromJSDate(d, { zone: TZ }).toISODate()),
    ['2026-01-06', '2026-01-20'],
  )
})

/**
 * Clock times and the instants they become. The web app's preview carries the
 * same table (`apps/web/src/lib/zonedTime.test.ts`): if the two ever disagree, a
 * device would show a time its alarm does not ring at.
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

test('clock times become the same instants the web preview predicts', () => {
  for (const fixture of ZONE_FIXTURES) {
    const [instant] = expandSchedule({
      schedule: { kind: 'once', timesOfDay: [fixture.time] },
      startDate: fixture.date,
      endDate: null,
      timeZone: fixture.zone,
      from: new Date(`${fixture.date}T00:00:00Z`),
      to: new Date(Date.parse(`${fixture.date}T00:00:00Z`) + 2 * 86_400_000),
    })
    assert.equal(instant?.toISOString(), fixture.utc, JSON.stringify(fixture))
  }
})

test('each firing carries the date and clock time it was scheduled for', () => {
  const firings = expandScheduleFirings({
    schedule: { kind: 'daily', timesOfDay: ['9:05', '02:30'] },
    startDate: '2026-03-07',
    endDate: '2026-03-08',
    timeZone: 'America/Toronto',
    from: new Date('2026-03-07T00:00:00Z'),
    to: new Date('2026-03-10T00:00:00Z'),
  })
  assert.deepEqual(
    firings.map((firing) => `${firing.at.toISOString()} ${firing.slot}`),
    [
      '2026-03-07T07:30:00.000Z 2026-03-07T02:30',
      '2026-03-07T14:05:00.000Z 2026-03-07T09:05',
      // Skipped by the spring change, placed at 3:30 EDT, still the 2:30 slot.
      '2026-03-08T07:30:00.000Z 2026-03-08T02:30',
      '2026-03-08T13:05:00.000Z 2026-03-08T09:05',
    ],
  )
})
