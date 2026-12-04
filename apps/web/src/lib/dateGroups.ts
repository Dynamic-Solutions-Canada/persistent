/**
 * Calendar date groups in the style of Windows File Explorer's "Group by date":
 * Today, Yesterday, Earlier this week, Last week, Earlier this month, Last month,
 * Earlier this year, A long time ago, and the matching groups looking ahead
 * (Tomorrow, Later this week, Next week, ...).
 *
 * Groups are calendar periods on this device, not rolling windows: "This week"
 * starts on the locale's first day of the week, and "this month" is the calendar
 * month. Like Explorer, the narrower period wins (a date in last week that was
 * also last month is "Last week").
 */
import { getFormattingLocale } from '../localization/localeState.js'

export type DateGroupKey =
  | 'longAgo'
  | 'earlierThisYear'
  | 'lastMonth'
  | 'earlierThisMonth'
  | 'lastWeek'
  | 'earlierThisWeek'
  | 'yesterday'
  | 'today'
  | 'tomorrow'
  | 'laterThisWeek'
  | 'nextWeek'
  | 'laterThisMonth'
  | 'nextMonth'
  | 'laterThisYear'
  | 'nextYearOrLater'

/** Every group from the furthest past to the furthest future. */
export const DATE_GROUP_ORDER: readonly DateGroupKey[] = [
  'longAgo',
  'earlierThisYear',
  'lastMonth',
  'earlierThisMonth',
  'lastWeek',
  'earlierThisWeek',
  'yesterday',
  'today',
  'tomorrow',
  'laterThisWeek',
  'nextWeek',
  'laterThisMonth',
  'nextMonth',
  'laterThisYear',
  'nextYearOrLater',
]

const DAY_MS = 86_400_000

/** Local midnight of `date`, as a timestamp. */
function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

/**
 * The first day of the week for the formatting locale (0 = Sunday), as Windows
 * takes it from the region. Falls back to Sunday where the browser cannot say.
 */
export function firstDayOfWeek(locale: string = getFormattingLocale()): number {
  try {
    const info = new Intl.Locale(locale) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number }
      weekInfo?: { firstDay: number }
    }
    const firstDay = (info.getWeekInfo?.() ?? info.weekInfo)?.firstDay
    // Intl numbers days 1 (Monday) to 7 (Sunday).
    return typeof firstDay === 'number' ? firstDay % 7 : 0
  } catch {
    return 0
  }
}

/** Local midnight starting the week that contains `date`. */
function startOfWeek(date: Date, weekStart: number): number {
  const offset = (date.getDay() - weekStart + 7) % 7
  return startOfDay(date) - offset * DAY_MS
}

/** Months between the calendar months of `from` and `to` (negative for earlier). */
function monthDiff(from: Date, to: Date): number {
  return (
    (to.getFullYear() - from.getFullYear()) * 12 +
    (to.getMonth() - from.getMonth())
  )
}

/**
 * A Date whose local calendar fields (year, month, day, hour) are `date`'s in
 * `timeZone`, so calendar arithmetic on this device follows that zone's days.
 */
export function wallClockIn(date: Date, timeZone: string): Date {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
    calendar: 'gregory',
    numberingSystem: 'latn',
  }).formatToParts(date)
  const part = (type: string) =>
    Number(parts.find((item) => item.type === type)?.value ?? 0)
  return new Date(
    part('year'),
    part('month') - 1,
    part('day'),
    part('hour'),
    part('minute'),
  )
}

/**
 * The Explorer-style group `date` falls in, seen from `now`. With `timeZone`, the
 * days are that zone's rather than this device's: a shared reminder's card shows
 * its time in the account's zone, so its group must agree with the card.
 */
export function dateGroupOf(
  date: Date,
  now: Date,
  weekStart: number = firstDayOfWeek(),
  timeZone?: string,
): DateGroupKey {
  if (timeZone) {
    date = wallClockIn(date, timeZone)
    now = wallClockIn(now, timeZone)
  }
  const days = Math.round((startOfDay(date) - startOfDay(now)) / DAY_MS)
  if (days === 0) return 'today'
  if (days === -1) return 'yesterday'
  if (days === 1) return 'tomorrow'

  const weeks = Math.round(
    (startOfWeek(date, weekStart) - startOfWeek(now, weekStart)) / (7 * DAY_MS),
  )
  const months = monthDiff(now, date)
  const years = date.getFullYear() - now.getFullYear()

  if (days < 0) {
    if (weeks === 0) return 'earlierThisWeek'
    if (weeks === -1) return 'lastWeek'
    if (months === 0) return 'earlierThisMonth'
    if (months === -1) return 'lastMonth'
    if (years === 0) return 'earlierThisYear'
    return 'longAgo'
  }
  if (weeks === 0) return 'laterThisWeek'
  if (weeks === 1) return 'nextWeek'
  if (months === 0) return 'laterThisMonth'
  if (months === 1) return 'nextMonth'
  if (years === 0) return 'laterThisYear'
  return 'nextYearOrLater'
}
