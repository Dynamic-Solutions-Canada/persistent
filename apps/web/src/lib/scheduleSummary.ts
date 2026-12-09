import { tr } from '../localization/i18n.js'
/**
 * Human-readable one-liner for a Schedule, used in reminder previews and details. Times are
 * rendered with the user's 12h/24h preference (pass it from a useSettings call).
 */
import type { Reminder, Schedule } from '@persistent/shared'
import {
  formatDate,
  formatMonthDay,
  formatTimeOfDay,
  type TimeFormat,
} from './datetime.js'
import { joinList, ordinal } from './format.js'

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** "the 1st", "the 1st and 15th", "the last day", "the 1st and the last day". */
export function monthlyDaysText(schedule: Schedule): string {
  const days = [...(schedule.daysOfMonth ?? [])]
    .sort((a, b) => a - b)
    .map(ordinal)
  // "the last day" carries its own article, so it joins as a whole phrase and the
  // shared leading "the" is only added when a numbered day starts the run.
  const parts = schedule.lastDayOfMonth ? [...days, tr('the last day')] : days
  if (parts.length === 0) return tr('no days')
  return days.length
    ? tr('monthly.days', { days: joinList(parts) })
    : joinList(parts)
}

/** "Mon, Wed, Fri", or null when no weekday is picked. */
function weekdaysText(schedule: Schedule): string | null {
  const days = (schedule.daysOfWeek ?? [])
    .map((d) => tr(DAY_NAMES[d] ?? ''))
    .join(', ')
  return days || null
}

/**
 * The full recurrence line with its times, e.g. "Every 2 weeks on Mon, Fri at
 * 9:00 AM". `startDate` (YYYY-MM-DD) supplies a yearly schedule's month and day,
 * which the schedule itself does not store.
 */
export function scheduleSummary(
  schedule: Schedule,
  timeFormat: TimeFormat,
  startDate: string,
): string {
  const times = schedule.timesOfDay
    .map((t) => formatTimeOfDay(t, timeFormat))
    .join(', ')
  // Absent on everything saved before counts existed, which repeated every period.
  const count = schedule.every ?? 1
  switch (schedule.kind) {
    case 'none':
      return tr('No date or time')
    case 'never':
      return tr('Never notifies you, a note')
    case 'once':
      return tr('Once at {{times}}', { times })
    case 'daily':
      if (count > 1) {
        return tr(
          schedule.skipWeekends
            ? 'schedule.interval-weekdays'
            : 'schedule.interval',
          { count, times },
        )
      }
      return tr(
        schedule.skipWeekends
          ? 'Weekdays at {{times}}'
          : 'Every day at {{times}}',
        { times },
      )
    case 'weekly':
    case 'custom': {
      const days = weekdaysText(schedule) ?? tr('No days')
      return count > 1
        ? tr('schedule.weekly-every', { count, days, times })
        : tr('{{days}} at {{times}}', { days, times })
    }
    case 'monthly':
      return count > 1
        ? tr('schedule.monthly-every', {
            count,
            days: monthlyDaysText(schedule),
            times,
          })
        : tr('Monthly on {{days}} at {{times}}', {
            days: monthlyDaysText(schedule),
            times,
          })
    case 'yearly':
      return tr('schedule.yearly', {
        count,
        date: formatMonthDay(startDate),
        times,
      })
    case 'interval':
      return tr(
        schedule.skipWeekends
          ? 'schedule.interval-weekdays'
          : 'schedule.interval',
        { count: schedule.everyNDays ?? 1, times },
      )
    default:
      return times
  }
}

/**
 * How a schedule repeats, without its time of day, for a line that already shows
 * the next firing's time ("Dec 6, 9:00 PM · Every Sun"). A schedule with several
 * times a day keeps them, since the next firing shows only one. Null for a
 * schedule that does not repeat (once, never, none).
 */
export function repeatRule(
  schedule: Schedule,
  timeFormat: TimeFormat,
  startDate: string,
): string | null {
  if (schedule.timesOfDay.length > 1) {
    return schedule.kind === 'once' ||
      schedule.kind === 'never' ||
      schedule.kind === 'none'
      ? null
      : scheduleSummary(schedule, timeFormat, startDate)
  }
  const count = schedule.every ?? 1
  switch (schedule.kind) {
    case 'daily':
      if (count > 1) {
        return tr(
          schedule.skipWeekends
            ? 'schedule.repeat-interval-weekdays'
            : 'schedule.repeat-interval',
          { count },
        )
      }
      return tr(schedule.skipWeekends ? 'Weekdays' : 'Every day')
    case 'weekly':
    case 'custom': {
      const days = weekdaysText(schedule)
      if (!days) return null
      return count > 1
        ? tr('schedule.repeat-weekly-every', { count, days })
        : tr('Every {{days}}', { days })
    }
    case 'monthly':
      return count > 1
        ? tr('schedule.repeat-monthly-every', {
            count,
            days: monthlyDaysText(schedule),
          })
        : tr('Monthly on {{days}}', { days: monthlyDaysText(schedule) })
    case 'yearly':
      return tr('schedule.repeat-yearly', {
        count,
        date: formatMonthDay(startDate),
      })
    case 'interval':
      return tr(
        schedule.skipWeekends
          ? 'schedule.repeat-interval-weekdays'
          : 'schedule.repeat-interval',
        { count: schedule.everyNDays ?? 1 },
      )
    default:
      return null
  }
}

/**
 * Reading-view schedule line. A one-time schedule needs its calendar date, which
 * the generic recurrence summary cannot supply from Schedule alone. Interpret
 * startDate as a calendar date, not as an instant in the browser's time zone.
 */
export function reminderScheduleLine(
  reminder: Pick<Reminder, 'schedule' | 'startDate'>,
  timeFormat: TimeFormat,
): string {
  const { schedule, startDate } = reminder
  if (schedule.kind !== 'once') {
    return scheduleSummary(schedule, timeFormat, startDate)
  }

  const date = formatDate(`${startDate}T12:00:00Z`, 'UTC')
  const time = schedule.timesOfDay
    .map((value) => formatTimeOfDay(value, timeFormat))
    .join(', ')
  if (!date) return scheduleSummary(schedule, timeFormat, startDate)
  return time ? tr('{{date}} at {{time}}', { date, time }) : date
}
