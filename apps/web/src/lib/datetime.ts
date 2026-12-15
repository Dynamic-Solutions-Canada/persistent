/**
 * Date/time formatting honoring the user's 12h/24h preference (see
 * settings/useSettings.tsx). Use these everywhere a date or time is shown so the
 * format stays consistent; never call toLocaleString/Date formatting directly
 * in components. Times never include seconds.
 */
import { getFormattingLocale } from '../localization/localeState.js'
import { tr } from '../localization/i18n.js'

export type TimeFormat = '12h' | '24h'

/** The locale's natural default, used when the user hasn't picked one. */
export function detectTimeFormat(
  locale: string = getFormattingLocale(),
): TimeFormat {
  try {
    // `hour12`/`hourCycle` are only resolved when an hour field is requested; an
    // optionless DateTimeFormat leaves them undefined (which wrongly read as 24h).
    const resolved = new Intl.DateTimeFormat(locale, {
      hour: 'numeric',
    }).resolvedOptions()
    if (resolved.hour12 !== undefined) return resolved.hour12 ? '12h' : '24h'
    return resolved.hourCycle === 'h11' || resolved.hourCycle === 'h12'
      ? '12h'
      : '24h'
  } catch {
    return '12h'
  }
}

/** Format a "HH:mm" time-of-day string, e.g. "08:05" -> "8:05 AM" or "08:05". */
export function formatTimeOfDay(hhmm: string, format: TimeFormat): string {
  const [rawHours, rawMinutes] = hhmm.split(':')
  const hours = Number(rawHours)
  const minutes = Number(rawMinutes)
  if (Number.isNaN(hours) || Number.isNaN(minutes)) return hhmm
  const date = new Date()
  date.setHours(hours, minutes, 0, 0)
  return new Intl.DateTimeFormat(getFormattingLocale(), {
    hour: 'numeric',
    minute: '2-digit',
    hour12: format === '12h',
  }).format(date)
}

/** Format an instant (ISO string or Date) as date + time, no seconds. */
export function formatDateTime(
  value: string | Date,
  format: TimeFormat,
  timeZone?: string,
): string {
  const date = typeof value === 'string' ? new Date(value) : value
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(getFormattingLocale(), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: format === '12h',
    timeZone,
  }).format(date)
}

/**
 * Compact relative day + time, e.g. "Today, 9:00 AM" / "Tomorrow, 9:00 AM" /
 * "Yesterday, 8:00 PM" / "Jun 24, 9:00 AM". Used in the reminder lists.
 */
export function formatWhen(
  value: string | Date,
  format: TimeFormat,
  timeZone?: string,
  now = new Date(),
): string {
  const date = typeof value === 'string' ? new Date(value) : value
  if (Number.isNaN(date.getTime())) return ''
  const time = new Intl.DateTimeFormat(getFormattingLocale(), {
    hour: 'numeric',
    minute: '2-digit',
    hour12: format === '12h',
    timeZone,
  }).format(date)

  const calendarDay = (instant: Date) => {
    const parts = new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      timeZone,
      calendar: 'gregory',
      numberingSystem: 'latn',
    }).formatToParts(instant)
    const part = (type: string) =>
      Number(parts.find((item) => item.type === type)?.value)
    return Date.UTC(part('year'), part('month') - 1, part('day'))
  }
  const dayDiff = Math.round(
    (calendarDay(date) - calendarDay(now)) / 86_400_000,
  )
  if (dayDiff === 0) return tr('Today, {{time}}', { time })
  if (dayDiff === 1) return tr('Tomorrow, {{time}}', { time })
  if (dayDiff === -1) return tr('Yesterday, {{time}}', { time })
  return `${formatDate(date, timeZone)}, ${time}`
}

/**
 * Format a calendar date (YYYY-MM-DD) as month and day only, e.g. "Mar 14", for
 * a date that recurs every year. Read as a calendar date, never as an instant in
 * the browser's zone, so it cannot shift a day.
 */
export function formatMonthDay(calendarDate: string): string {
  const date = new Date(`${calendarDate}T12:00:00Z`)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(getFormattingLocale(), {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(date)
}

/** Format an instant as date only. */
export function formatDate(value: string | Date, timeZone?: string): string {
  const date = typeof value === 'string' ? new Date(value) : value
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(getFormattingLocale(), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone,
  }).format(date)
}

/**
 * A time zone's name for people, with its city so zones that share a name stay
 * apart: "West Africa Time (Lagos)", "Mountain Time (Phoenix)". The name is in
 * the formatting locale; the city comes from the IANA id, which has no
 * translations. Where the locale has no name, only an offset such as "GMT+1",
 * the offset still goes first so the reader can see the difference.
 * `locale` defaults to the formatting locale.
 */
export function formatTimeZoneName(
  timeZone: string,
  locale: string = getFormattingLocale(),
): string {
  const city = timeZone.includes('/')
    ? (timeZone.split('/').pop() ?? '').replace(/_/g, ' ')
    : ''
  let name = timeZone
  try {
    const parts = new Intl.DateTimeFormat(locale, {
      timeZone,
      timeZoneName: 'longGeneric',
    }).formatToParts(new Date())
    name = parts.find((part) => part.type === 'timeZoneName')?.value ?? name
  } catch {
    // An id this runtime does not know: show it as stored.
    return timeZone
  }
  return city ? `${name} (${city})` : name
}
