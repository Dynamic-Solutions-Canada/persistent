import { tr } from '../localization/i18n.js'
/**
 * Computes a human "fires next" preview for the reminder editor so the firing
 * time is visible at the point of saving. Which days fire comes from the shared
 * `scheduleDays`, the same rules the server expands with; this places the times
 * of day in the account's time zone, as the server does (`lib/zonedTime.ts`), so
 * a device in another zone still predicts the instant its alarm will ring. The
 * server scheduler remains the source of truth for the instant itself.
 *
 * Every function takes that zone as an optional `timeZone`; without one they use
 * this device's zone, which is the same thing whenever the two agree.
 */
import {
  parseCivilDate,
  scheduleDays,
  type Reminder,
  type Schedule,
  type ScheduleKind,
} from '@persistent/shared'
import { formatTimeOfDay, formatDate, type TimeFormat } from './datetime.js'
import { civilDayIn, instantAt } from './zonedTime.js'

export interface SchedulePreviewInput {
  kind: ScheduleKind
  timesOfDay: string[]
  daysOfWeek: number[]
  /** Monthly: calendar days 1-31. A day the month lacks is skipped, not clamped. */
  daysOfMonth: number[]
  /** Monthly: also fire on the month's final day, whatever its number. */
  lastDayOfMonth: boolean
  /** Legacy `interval` kind only. */
  everyNDays: number
  /** Repeat every N days, weeks, months or years; absent means 1. */
  every?: number
  /** First day of the week for every-N-weeks (0 = Sunday); absent means Sunday. */
  weekStart?: number
  skipWeekends: boolean
  startDate: string // YYYY-MM-DD (local)
  endDate: string // '' = none
}

// Mirrors the server's one-shot back-fill window (`materializeReminder` in
// apps/api/src/lib/scheduler.ts uses `from = now - 48h` for `once`): a one-time
// reminder whose instant is up to 48h in the past still materializes and fires
// immediately. So its preview must say "fires right away", not "no upcoming fire":
// the common case of a new reminder left at its default time of *now*, which
// has slipped a few seconds into the past by the time you save.
const DAY_MS = 86_400_000

const ONCE_BACKFILL_MS = 48 * 60 * 60 * 1000

/** The schedule a preview input describes, in the shape the day matcher reads. */
function toSchedule(input: SchedulePreviewInput): Schedule {
  return {
    kind: input.kind,
    timesOfDay: input.timesOfDay,
    daysOfWeek: input.daysOfWeek,
    daysOfMonth: input.daysOfMonth,
    lastDayOfMonth: input.lastDayOfMonth,
    everyNDays: input.everyNDays,
    every: input.every,
    weekStart: input.weekStart,
    skipWeekends: input.skipWeekends,
  }
}

/**
 * The next instant this schedule fires at or after now, or null if none.
 * `timeZone` is the account's, which the schedule's dates and times are in.
 */
export function nextFire(
  input: SchedulePreviewInput,
  now: Date = new Date(),
  timeZone?: string,
): Date | null {
  const start = parseCivilDate(input.startDate)
  if (!start) return null
  const end = input.endDate ? parseCivilDate(input.endDate) : null
  const times = input.timesOfDay.filter((t) => /^\d{1,2}:\d{2}$/.test(t)).sort()
  if (times.length === 0) return null

  // "Today" is the account zone's today: near midnight it can differ from the
  // device's by a day.
  const today = civilDayIn(now, timeZone)

  // The day sequence ends on its own (end date, a one-off's single day, a
  // schedule that can never match), and every day it yields that is after today
  // has a time still ahead, so this returns within a step or two of the first day.
  for (const day of scheduleDays(toSchedule(input), start, today, end)) {
    for (const t of times) {
      const fire = instantAt(day, t, timeZone)
      if (fire && fire.getTime() >= now.getTime()) return fire
    }
  }
  return null
}

/**
 * Whether a `once` reminder will fire *right away*: its single instant is in the
 * recent past that the server still back-fills (see ONCE_BACKFILL_MS). `nextFire`
 * returns null for these (there's no *future* fire), so the preview would wrongly
 * read "no upcoming fire" without this.
 */
export function firesRightAway(
  input: SchedulePreviewInput,
  now: Date = new Date(),
  timeZone?: string,
): boolean {
  if (input.kind !== 'once') return false
  const start = parseCivilDate(input.startDate)
  if (!start) return false
  const earliest = now.getTime() - ONCE_BACKFILL_MS
  for (const t of input.timesOfDay) {
    const fire = instantAt(start, t, timeZone)
    if (!fire) continue
    const ms = fire.getTime()
    // Past (nextFire wouldn't return it) but recent enough that the server fires it.
    if (ms < now.getTime() && ms >= earliest) return true
  }
  return false
}

/** The next fire instant for a reminder (null if paused or no upcoming fire). */
export function reminderNextFire(
  reminder: Reminder,
  now: Date = new Date(),
  timeZone?: string,
): Date | null {
  if (!reminder.active) return null
  const s = reminder.schedule
  return nextFire(
    {
      kind: s.kind,
      timesOfDay: s.timesOfDay,
      daysOfWeek: s.daysOfWeek ?? [],
      daysOfMonth: s.daysOfMonth ?? [],
      lastDayOfMonth: s.lastDayOfMonth ?? false,
      everyNDays: s.everyNDays ?? 1,
      every: s.every,
      weekStart: s.weekStart,
      skipWeekends: s.skipWeekends ?? false,
      startDate: reminder.startDate,
      endDate: reminder.endDate ?? '',
    },
    now,
    timeZone,
  )
}

function hhmm(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * A short sentence like "Notifies you today at 2:50 PM, in 3 minutes", or null
 * when the schedule has no upcoming fire (e.g. a one-time date/time already
 * passed). The schedule is read in `timeZone` (the account's); the sentence
 * gives the resulting instant on this device's clock, so on a device in another
 * zone it says when the alarm will really ring here.
 *
 * The user-facing wording is deliberately "notifies you" rather than the model's
 * word, "fires"; see the vocabulary note in docs/notification-behavior.md. The
 * identifiers here keep the model's word; only what the user reads changes.
 */
export function fireSummary(
  input: SchedulePreviewInput,
  timeFormat: TimeFormat,
  now: Date = new Date(),
  timeZone?: string,
): string | null {
  const fire = nextFire(input, now, timeZone)
  // No future fire, but a just-passed one-shot the server back-fills fires now.
  if (!fire)
    return firesRightAway(input, now, timeZone)
      ? tr('Notifies you right away')
      : null

  const time = formatTimeOfDay(hhmm(fire), timeFormat)
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const fireDay = new Date(fire)
  fireDay.setHours(0, 0, 0, 0)
  const dayDiff = Math.round((fireDay.getTime() - today.getTime()) / DAY_MS)

  const minutes = Math.round((fire.getTime() - now.getTime()) / 60_000)
  let soon = ''
  if (minutes < 60) {
    soon =
      minutes < 1
        ? tr('preview.under-minute')
        : tr('preview.minutes', { count: minutes })
  } else if (minutes < 24 * 60) {
    soon = tr('preview.hours', { count: Math.round(minutes / 60) })
  }

  const key =
    dayDiff === 0
      ? 'preview.today'
      : dayDiff === 1
        ? 'preview.tomorrow'
        : 'preview.date'
  return tr(key, { time, date: formatDate(fire), soon })
}

// Re-exported for callers building the input from a full Schedule, if needed.
export type { Schedule }
