import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  firesRightAway,
  fireSummary,
  nextFire,
  type SchedulePreviewInput,
} from './schedule-preview.js'

// Fixed "now" with seconds past the minute, the real trigger: a new reminder's
// default time is the current minute (HH:mm), so by save it has just slipped past.
const NOW = new Date(2026, 6, 1, 12, 0, 30) // Jul 1 2026, 12:00:30 local

function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function input(overrides: Partial<SchedulePreviewInput>): SchedulePreviewInput {
  return {
    kind: 'once',
    timesOfDay: ['12:00'],
    daysOfWeek: [],
    daysOfMonth: [],
    lastDayOfMonth: false,
    everyNDays: 1,
    skipWeekends: false,
    startDate: ymd(NOW),
    endDate: '',
    ...overrides,
  }
}

test('a just-passed one-shot (default time, saved a moment later) fires right away', () => {
  assert.equal(firesRightAway(input({}), NOW), true)
  assert.equal(fireSummary(input({}), '24h', NOW), 'Notifies you right away')
})

test('a future one-shot shows its upcoming time, not "right away"', () => {
  const future = input({ timesOfDay: ['13:00'] })
  assert.equal(firesRightAway(future, NOW), false)
  assert.match(fireSummary(future, '24h', NOW) ?? '', /^Notifies you today/)
})

test('a one-shot older than the 48h back-fill window has no upcoming fire', () => {
  const stale = input({
    startDate: ymd(new Date(NOW.getTime() - 3 * 86_400_000)),
  })
  assert.equal(firesRightAway(stale, NOW), false)
  assert.equal(fireSummary(stale, '24h', NOW), null)
})

test('a repeating schedule is never "right away" for a passed time (server does not back-fill it)', () => {
  const daily = input({ kind: 'daily', timesOfDay: ['06:00'] })
  assert.equal(firesRightAway(daily, NOW), false)
  // It rolls to the next day rather than firing now.
  assert.match(fireSummary(daily, '24h', NOW) ?? '', /^Notifies you tomorrow/)
})

test('no time set is genuinely no upcoming fire', () => {
  const noTime = input({ timesOfDay: [] })
  assert.equal(firesRightAway(noTime, NOW), false)
  assert.equal(fireSummary(noTime, '24h', NOW), null)
})

// --- Monthly: the preview must agree with the server's expansion --------------

test("monthly on the 1st rolls to next month once this month's day has passed", () => {
  // NOW is Jul 1 12:00:30, so today's 09:00 firing is already behind us.
  const monthly = input({
    kind: 'monthly',
    timesOfDay: ['09:00'],
    daysOfMonth: [1],
  })
  assert.match(fireSummary(monthly, '24h', NOW) ?? '', /^Notifies you on Aug 1/)
})

test('monthly picks the soonest of several days of the month', () => {
  const monthly = input({
    kind: 'monthly',
    timesOfDay: ['09:00'],
    daysOfMonth: [1, 15],
  })
  assert.match(
    fireSummary(monthly, '24h', NOW) ?? '',
    /^Notifies you on Jul 15/,
  )
})

test('a day the month lacks is skipped, matching the server (never clamped)', () => {
  // September has no 31st, so a "31st" reminder next fires in October.
  const monthly = input({
    kind: 'monthly',
    timesOfDay: ['09:00'],
    daysOfMonth: [31],
    startDate: '2026-09-01',
    endDate: '',
  })
  assert.match(
    fireSummary(monthly, '24h', new Date(2026, 8, 1, 12, 0)) ?? '',
    /^Notifies you on Oct 31/,
  )
})

test("lastDayOfMonth resolves to the month's real final day", () => {
  const monthly = input({
    kind: 'monthly',
    timesOfDay: ['09:00'],
    lastDayOfMonth: true,
  })
  assert.match(
    fireSummary(monthly, '24h', NOW) ?? '',
    /^Notifies you on Jul 31/,
  )
})

test('a yearly schedule previews its next anniversary, years ahead when the count says so', () => {
  const now = new Date(2026, 6, 1, 12, 0, 0)
  const fire = nextFire(
    input({
      kind: 'yearly',
      every: 3,
      startDate: '2025-03-14',
      timesOfDay: ['09:00'],
    }),
    now,
  )
  assert.equal(fire?.getFullYear(), 2028)
  assert.equal(fire?.getMonth(), 2)
  assert.equal(fire?.getDate(), 14)
})

test('a firing years away previews with its full date', () => {
  const now = new Date(2026, 6, 1, 12, 0, 0)
  const summary = fireSummary(
    input({
      kind: 'yearly',
      every: 3,
      startDate: '2025-03-14',
      timesOfDay: ['09:00'],
    }),
    '12h',
    now,
  )
  assert.match(summary ?? '', /2028/)
})

// GitHub issue #57: a Lagos account opened on a phone in Toronto. The schedule's
// clock times are Lagos time whatever zone the device (or this test) runs in.
test('the next firing is worked out in the account zone, not the device zone', () => {
  const now = new Date('2026-12-14T07:45:00Z') // 8:45 AM Lagos, 2:45 AM Toronto
  const at236 = input({
    kind: 'once',
    timesOfDay: ['14:36'],
    startDate: '2026-12-14',
  })
  assert.equal(
    nextFire(at236, now, 'Africa/Lagos')?.toISOString(),
    '2026-12-14T13:36:00.000Z',
  )
  assert.equal(
    nextFire(at236, now, 'America/Toronto')?.toISOString(),
    '2026-12-14T19:36:00.000Z',
  )
})

test("the account zone's today decides which day comes next", () => {
  // 6:45 PM Dec 14 in Toronto is already 12:45 AM Dec 15 in Lagos.
  const now = new Date('2026-12-14T23:45:00Z')
  const daily = input({
    kind: 'daily',
    timesOfDay: ['00:30'],
    startDate: '2026-12-01',
  })
  // Lagos has passed its 12:30 AM on Dec 15, so the next is Dec 16 Lagos time.
  assert.equal(
    nextFire(daily, now, 'Africa/Lagos')?.toISOString(),
    '2026-12-15T23:30:00.000Z',
  )
})

test('a one-shot just passed in the account zone fires right away', () => {
  const now = new Date('2026-12-14T14:00:00Z')
  const at236 = input({
    kind: 'once',
    timesOfDay: ['14:36'],
    startDate: '2026-12-14',
  })
  // 2:36 PM Lagos was 24 minutes ago; 2:36 PM Toronto is still ahead.
  assert.equal(firesRightAway(at236, now, 'Africa/Lagos'), true)
  assert.equal(firesRightAway(at236, now, 'America/Toronto'), false)
})
