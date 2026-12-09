import test from 'node:test'
import assert from 'node:assert/strict'
import type { Schedule } from './reminders.js'
import { scheduleSchema } from './reminders.js'
import {
  parseCivilDate,
  scheduleDays,
  scheduleSkipWarning,
  type CivilDate,
} from './schedule-days.js'

const date = (value: string): CivilDate => parseCivilDate(value)!

/** The first `count` firing days from `from`, as YYYY-MM-DD strings. */
function firstDays(
  schedule: Schedule,
  start: string,
  count: number,
  from = start,
  end: string | null = null,
): string[] {
  const days: string[] = []
  for (const day of scheduleDays(
    schedule,
    date(start),
    date(from),
    end ? date(end) : null,
  )) {
    days.push(
      `${day.year}-${String(day.month).padStart(2, '0')}-${String(day.day).padStart(2, '0')}`,
    )
    if (days.length >= count) break
  }
  return days
}

const at = { timesOfDay: ['09:00'] }

test('daily every N days counts from the start date', () => {
  assert.deepEqual(
    firstDays(
      { kind: 'daily', every: 3, ...at },
      '2026-01-01',
      3,
      '2026-01-02',
    ),
    ['2026-01-04', '2026-01-07', '2026-01-10'],
  )
})

test('the legacy interval kind still fires every everyNDays days', () => {
  assert.deepEqual(
    firstDays({ kind: 'interval', everyNDays: 2, ...at }, '2026-01-01', 3),
    ['2026-01-01', '2026-01-03', '2026-01-05'],
  )
})

test('every 7 days from a Saturday with weekends skipped never fires, and ends', () => {
  // 2026-01-03 is a Saturday.
  assert.deepEqual(
    firstDays(
      { kind: 'daily', every: 7, skipWeekends: true, ...at },
      '2026-01-03',
      1,
    ),
    [],
  )
})

test("every 2 weeks fires in the first chosen day's week, skips one, then fires again", () => {
  // 2026-01-07 is a Wednesday. Monday-start weeks: Jan 5-11 is active, Jan
  // 12-18 is not, Jan 19-25 is.
  const schedule: Schedule = {
    kind: 'weekly',
    every: 2,
    weekStart: 1,
    daysOfWeek: [1, 5],
    ...at,
  }
  assert.deepEqual(firstDays(schedule, '2026-01-07', 4), [
    '2026-01-09',
    '2026-01-19',
    '2026-01-23',
    '2026-02-02',
  ])
})

test('the saved week start decides which weeks are active', () => {
  // Sunday and Wednesday, every 2 weeks, from Wednesday Jan 7. With Sunday-start
  // weeks, Sunday Jan 11 opens the skipped week; with Monday-start weeks it
  // closes the active one.
  const days: Schedule = {
    kind: 'weekly',
    every: 2,
    daysOfWeek: [0, 3],
    ...at,
  }
  assert.deepEqual(firstDays({ ...days, weekStart: 0 }, '2026-01-07', 3), [
    '2026-01-07',
    '2026-01-18',
    '2026-01-21',
  ])
  assert.deepEqual(firstDays({ ...days, weekStart: 1 }, '2026-01-07', 3), [
    '2026-01-07',
    '2026-01-11',
    '2026-01-21',
  ])
})

test('a cycle starts at the first chosen day, not a passed one in the start week', () => {
  // Made on Tuesday Dec 8: the first Monday is Dec 14, then every other one.
  assert.deepEqual(
    firstDays(
      { kind: 'weekly', every: 2, weekStart: 1, daysOfWeek: [1], ...at },
      '2026-12-08',
      2,
    ),
    ['2026-12-14', '2026-12-28'],
  )
  // And "every 3 months on the 1st" made on Dec 8 starts in January.
  assert.deepEqual(
    firstDays(
      { kind: 'monthly', every: 3, daysOfMonth: [1], ...at },
      '2026-12-08',
      2,
    ),
    ['2027-01-01', '2027-04-01'],
  )
})

test('every 3 months counts whole months from the first chosen day', () => {
  assert.deepEqual(
    firstDays(
      { kind: 'monthly', every: 3, daysOfMonth: [15], ...at },
      '2026-01-20',
      3,
    ),
    ['2026-02-15', '2026-05-15', '2026-08-15'],
  )
})

test('every N months picks up mid-cycle from a later window', () => {
  assert.deepEqual(
    firstDays(
      { kind: 'monthly', every: 2, lastDayOfMonth: true, ...at },
      '2026-01-01',
      2,
      '2026-04-10',
    ),
    ['2026-05-31', '2026-07-31'],
  )
})

test('a yearly-spaced 31st anchors on the first month that has one', () => {
  assert.deepEqual(
    firstDays(
      { kind: 'monthly', every: 12, daysOfMonth: [31], ...at },
      '2026-02-01',
      2,
    ),
    ['2026-03-31', '2027-03-31'],
  )
})

test('yearly fires on the start date every N years', () => {
  assert.deepEqual(
    firstDays(
      { kind: 'yearly', every: 2, ...at },
      '2026-03-14',
      3,
      '2026-03-15',
    ),
    ['2028-03-14', '2030-03-14', '2032-03-14'],
  )
})

test('a Feb 29 yearly start fires only in leap years', () => {
  assert.deepEqual(firstDays({ kind: 'yearly', ...at }, '2028-02-29', 3), [
    '2028-02-29',
    '2032-02-29',
    '2036-02-29',
  ])
})

test('the end date stops every kind', () => {
  assert.deepEqual(
    firstDays(
      { kind: 'yearly', ...at },
      '2026-06-01',
      5,
      '2026-06-01',
      '2028-01-01',
    ),
    ['2026-06-01', '2027-06-01'],
  )
})

test('a skip warning names monthly days some months lack', () => {
  const monthly = (days: number[], every = 1): Schedule => ({
    kind: 'monthly',
    daysOfMonth: days,
    every,
    ...at,
  })
  assert.equal(scheduleSkipWarning(monthly([28]), date('2026-01-01')), null)
  assert.equal(
    scheduleSkipWarning(monthly([31]), date('2026-01-01')),
    'month-days',
  )
  // Every other month from January lands on Jan, Mar, May, Jul, Sep and Nov:
  // all have a 30th, but September and November have no 31st.
  assert.equal(scheduleSkipWarning(monthly([30], 2), date('2026-01-01')), null)
  assert.equal(
    scheduleSkipWarning(monthly([31], 2), date('2026-01-01')),
    'month-days',
  )
  assert.equal(
    scheduleSkipWarning({ kind: 'yearly', ...at }, date('2028-02-29')),
    'leap-day',
  )
})

test('the schema caps every by kind and refuses it on kinds without a count', () => {
  const base = { timesOfDay: ['09:00'] }
  assert.ok(
    scheduleSchema.safeParse({ kind: 'yearly', every: 25, ...base }).success,
  )
  assert.ok(
    !scheduleSchema.safeParse({ kind: 'yearly', every: 26, ...base }).success,
  )
  assert.ok(
    !scheduleSchema.safeParse({
      kind: 'weekly',
      every: 53,
      daysOfWeek: [1],
      ...base,
    }).success,
  )
  assert.ok(
    !scheduleSchema.safeParse({ kind: 'once', every: 2, ...base }).success,
  )
})
