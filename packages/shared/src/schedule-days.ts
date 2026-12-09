/**
 * Which calendar days a schedule fires on. The one implementation of the
 * recurrence rules, shared so the server's expansion (`schedule-expand.ts`, which
 * places times of day in the user's zone with luxon) and the editor's "notifies
 * you next" preview (which uses the browser's zone) cannot disagree about a day.
 *
 * Everything here works on plain calendar dates with no time zone: a schedule
 * says "the 15th, every 3 months", and only the caller knows where that day is.
 *
 * Long intervals jump rather than walk: monthly steps a month at a time and
 * yearly a year at a time, so "every 25 years" costs 25 steps, not 9,000 days.
 */
import type { Schedule } from './reminders.js'

/** A calendar date with no zone. `month` is 1 to 12. */
export interface CivilDate {
  year: number
  month: number
  day: number
}

const DAY_MS = 86_400_000

/**
 * Consecutive empty active months or years before giving up. A month or year
 * "in the cycle" can still have no matching day (the 31st in a 30-day month, Feb
 * 29 outside a leap year), and some schedules never match at all ("the 31st,
 * every 12 months, from February"). These bounds outlast every real gap: a leap
 * day is at most 8 years apart (2096 to 2104).
 */
const MAX_EMPTY_MONTHS = 48
const MAX_EMPTY_YEARS = 16

/** Parse `YYYY-MM-DD` into a calendar date, or null when malformed or impossible. */
export function parseCivilDate(value: string): CivilDate | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null

  const date = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  }
  if (date.month < 1 || date.month > 12) return null
  if (date.day < 1 || date.day > daysInMonth(date.year, date.month)) return null
  return date
}

/** Days since 1970-01-01 for a calendar date; a stable integer to do arithmetic on. */
function toDayNumber(date: CivilDate): number {
  return Math.round(Date.UTC(date.year, date.month - 1, date.day) / DAY_MS)
}

function fromDayNumber(dayNumber: number): CivilDate {
  const date = new Date(dayNumber * DAY_MS)
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  }
}

/** 0 = Sunday .. 6 = Saturday. 1970-01-01 was a Thursday. */
function weekdayOf(dayNumber: number): number {
  return (((dayNumber + 4) % 7) + 7) % 7
}

/** The number of days in a month; `month` is 1 to 12. */
export function daysInMonth(year: number, month: number): number {
  // Day 0 of the following month is the last day of this one.
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

/** The smallest k >= 0 with base + k * step >= target. */
function firstStepAtOrAfter(
  base: number,
  target: number,
  step: number,
): number {
  return Math.max(0, Math.ceil((target - base) / step))
}

/**
 * Yield, in order, every calendar day the schedule fires on from `from` onward,
 * never before `start` (the reminder's start date, which also anchors every
 * "every N" cycle) and never after `end` (inclusive; null when open-ended).
 *
 * The sequence is lazy and may be endless, so the caller stops reading once it
 * has what it needs. It ends by itself at `end`, after a one-off's single day,
 * for the two timeless kinds (they have no firing day), and once a monthly or
 * yearly schedule has gone long enough without a matching day that it never will.
 */
export function* scheduleDays(
  schedule: Schedule,
  start: CivilDate,
  from: CivilDate,
  end: CivilDate | null,
): Generator<CivilDate> {
  const startDay = toDayNumber(start)
  const firstDay = Math.max(startDay, toDayNumber(from))
  const endDay = end ? toDayNumber(end) : Number.POSITIVE_INFINITY

  switch (schedule.kind) {
    case 'none':
    case 'never':
      return

    case 'once':
      if (startDay >= firstDay && startDay <= endDay) yield start
      return

    case 'daily':
    case 'interval':
      yield* dailyDays(schedule, startDay, firstDay, endDay)
      return

    case 'weekly':
    case 'custom':
      yield* weeklyDays(schedule, startDay, firstDay, endDay)
      return

    case 'monthly':
      yield* monthlyDays(schedule, start, firstDay, endDay)
      return

    case 'yearly':
      yield* yearlyDays(schedule, start, firstDay, endDay)
      return
  }
}

/** Every N days from the start date, optionally leaving out Saturdays and Sundays. */
function* dailyDays(
  schedule: Schedule,
  startDay: number,
  firstDay: number,
  endDay: number,
): Generator<CivilDate> {
  // The legacy `interval` kind keeps its count in `everyNDays`.
  const every =
    schedule.kind === 'interval'
      ? (schedule.everyNDays ?? 1)
      : (schedule.every ?? 1)

  // Weekdays repeat every 7 steps, so 7 skipped steps in a row means every
  // remaining step lands on a weekend (every 7 days, starting on a Saturday).
  let skippedInARow = 0
  let day = startDay + firstStepAtOrAfter(startDay, firstDay, every) * every

  for (; day <= endDay; day += every) {
    const weekday = weekdayOf(day)
    const isWeekend = weekday === 0 || weekday === 6

    if (schedule.skipWeekends && isWeekend) {
      skippedInARow += 1
      if (skippedInARow >= 7) return
      continue
    }

    skippedInARow = 0
    yield fromDayNumber(day)
  }
}

/**
 * The chosen weekdays in every Nth week. Weeks begin on the saved `weekStart`,
 * and the first active week is the one holding the first chosen weekday on or
 * after the start date, so "every 2 weeks on Monday" made on a Tuesday first
 * fires the coming Monday rather than skipping a cycle.
 */
function* weeklyDays(
  schedule: Schedule,
  startDay: number,
  firstDay: number,
  endDay: number,
): Generator<CivilDate> {
  const every = schedule.kind === 'custom' ? 1 : (schedule.every ?? 1)
  const weekStart = schedule.weekStart ?? 0
  const weekdays = new Set(schedule.daysOfWeek ?? [])
  // An empty set never matches; the schema forbids it, but don't loop forever.
  if (weekdays.size === 0) return

  const weekBeginning = (day: number) =>
    day - ((weekdayOf(day) - weekStart + 7) % 7)

  // One of the next seven days is always a chosen weekday.
  let firstMatch = startDay
  while (!weekdays.has(weekdayOf(firstMatch))) firstMatch += 1
  const anchorWeek = weekBeginning(firstMatch)
  const stride = 7 * every

  let week =
    anchorWeek +
    firstStepAtOrAfter(anchorWeek, weekBeginning(firstDay), stride) * stride

  for (; week <= endDay; week += stride) {
    for (let offset = 0; offset < 7; offset += 1) {
      const day = week + offset
      if (day < firstDay) continue
      if (day > endDay) return
      if (weekdays.has(weekdayOf(day))) yield fromDayNumber(day)
    }
  }
}

/** The days a monthly schedule picks in one month, ascending; empty if none exist there. */
function monthDays(schedule: Schedule, year: number, month: number): number[] {
  const length = daysInMonth(year, month)
  const days = [...new Set(schedule.daysOfMonth ?? [])]
    .filter((day) => day <= length)
    .sort((a, b) => a - b)
  if (schedule.lastDayOfMonth && !days.includes(length)) days.push(length)
  return days
}

/** Months since year 0 for a year and 1-based month: one integer to step through. */
function monthNumber(year: number, month: number): number {
  return year * 12 + (month - 1)
}

/**
 * The month a monthly schedule's cycle is counted from: the one holding its
 * first chosen day on or after the start date. "Every 3 months on the 1st" made
 * on Dec 8 starts in January, not in December with the 1st already gone. Null
 * when no month ever has a chosen day (the schema forbids that).
 */
export function monthlyAnchorMonth(
  schedule: Schedule,
  start: CivilDate,
): number | null {
  const startMonth = monthNumber(start.year, start.month)
  for (let step = 0; step < MAX_EMPTY_MONTHS; step += 1) {
    const month = startMonth + step
    const days = monthDays(schedule, Math.floor(month / 12), (month % 12) + 1)
    // In the start month itself, only a day not yet passed counts.
    if (days.some((day) => step > 0 || day >= start.day)) return month
  }
  return null
}

/**
 * The chosen days of every Nth month, counted from `monthlyAnchorMonth`. A
 * numbered day the month lacks is skipped, never clamped; `lastDayOfMonth` is
 * how a schedule says "the end of the month".
 */
function* monthlyDays(
  schedule: Schedule,
  start: CivilDate,
  firstDay: number,
  endDay: number,
): Generator<CivilDate> {
  const every = schedule.every ?? 1
  const anchorMonth = monthlyAnchorMonth(schedule, start)
  if (anchorMonth == null) return
  const first = fromDayNumber(firstDay)
  const firstMonth = monthNumber(first.year, first.month)

  let month =
    anchorMonth + firstStepAtOrAfter(anchorMonth, firstMonth, every) * every
  let emptyInARow = 0

  for (; ; month += every) {
    const year = Math.floor(month / 12)
    const monthOfYear = (month % 12) + 1
    if (toDayNumber({ year, month: monthOfYear, day: 1 }) > endDay) return

    const days = monthDays(schedule, year, monthOfYear)
    if (days.length === 0) {
      emptyInARow += 1
      if (emptyInARow >= MAX_EMPTY_MONTHS) return
      continue
    }
    emptyInARow = 0

    for (const day of days) {
      const dayNumber = toDayNumber({ year, month: monthOfYear, day })
      if (dayNumber < firstDay) continue
      if (dayNumber > endDay) return
      yield { year, month: monthOfYear, day }
    }
  }
}

/**
 * The start date's month and day, every Nth year from the start year. A Feb 29
 * start fires only in leap years, matching the monthly rule of skipping a day
 * the month does not have.
 */
function* yearlyDays(
  schedule: Schedule,
  start: CivilDate,
  firstDay: number,
  endDay: number,
): Generator<CivilDate> {
  const every = schedule.every ?? 1
  const firstYear = fromDayNumber(firstDay).year

  let year =
    start.year + firstStepAtOrAfter(start.year, firstYear, every) * every
  let emptyInARow = 0

  for (; ; year += every) {
    if (toDayNumber({ year, month: 1, day: 1 }) > endDay) return

    if (start.day > daysInMonth(year, start.month)) {
      emptyInARow += 1
      if (emptyInARow >= MAX_EMPTY_YEARS) return
      continue
    }
    emptyInARow = 0

    const date = { year, month: start.month, day: start.day }
    const dayNumber = toDayNumber(date)
    if (dayNumber < firstDay) continue
    if (dayNumber > endDay) return
    yield date
  }
}

/**
 * Whether the chosen days will sometimes have nothing to fire on, so the editor
 * can say so: a numbered day past the 28th in a monthly schedule, or a Feb 29
 * yearly start. Null when every cycle has its day.
 */
export function scheduleSkipWarning(
  schedule: Schedule,
  start: CivilDate | null,
): 'month-days' | 'leap-day' | null {
  if (schedule.kind === 'monthly') {
    const every = schedule.every ?? 1
    const longest = Math.max(0, ...(schedule.daysOfMonth ?? []))
    if (longest <= 28) return null

    // Without a start month, assume the cycle can reach any month.
    const anchorMonth = start ? monthlyAnchorMonth(schedule, start) : null
    if (anchorMonth == null) return 'month-days'

    // Twelve steps visit every month of the year the cycle can ever land on.
    // February counts as 28 days, since most years it is.
    for (let step = 0; step < 12; step += 1) {
      const monthOfYear = ((anchorMonth + step * every) % 12) + 1
      const length = monthOfYear === 2 ? 28 : daysInMonth(2001, monthOfYear)
      if (longest > length) return 'month-days'
    }
    return null
  }

  if (schedule.kind === 'yearly' && start) {
    return start.month === 2 && start.day === 29 ? 'leap-day' : null
  }

  return null
}
