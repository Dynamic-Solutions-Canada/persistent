/**
 * Timezone-correct expansion of a reminder Schedule into firing instants.
 *
 * Times-of-day are interpreted in the user's IANA time zone (DST-correct via
 * luxon), so "08:00 daily" lands at 08:00 local even across clock changes.
 * Returns UTC Date instants within the half-open window [from, to). Which days
 * fire is decided by the shared `scheduleDays`, which the editor preview uses too.
 */
import { DateTime } from 'luxon'
import { parseCivilDate, scheduleDays, type Schedule } from '@persistent/shared'

export interface ExpandInput {
  schedule: Schedule
  /** Calendar date YYYY-MM-DD, in the user's zone. */
  startDate: string
  /** Calendar date YYYY-MM-DD, in the user's zone, inclusive. Null = open-ended. */
  endDate: string | null
  timeZone: string
  from: Date
  to: Date
  /** Stop after the first matching day that supplies this many instants. */
  maxResults?: number
}

/**
 * A horizon for "when does this fire next" questions. The day matcher jumps
 * month by month and year by year, so a far horizon costs little, and it has to
 * reach a 25-year interval that starts on a leap day.
 */
export const NEXT_FIRE_HORIZON_MS = 120 * 366 * 24 * 60 * 60 * 1000

/** One firing a schedule asks for: its instant and the clock slot it is for. */
export interface ScheduledFiring {
  at: Date
  /**
   * The calendar date and clock time the schedule names, "YYYY-MM-DDTHH:mm",
   * in the zone it was expanded in. It identifies the firing independently of
   * the zone, so moving the account to another zone cannot fire the same
   * date and time twice (`ReminderOccurrence.localSlot`).
   */
  slot: string
}

/**
 * The firing instants of a schedule inside [from, to), in ascending order. The
 * shared `scheduleDays` decides which calendar days fire; this places each time
 * of day on those days in the user's zone.
 */
export function expandSchedule(input: ExpandInput): Date[] {
  return expandScheduleFirings(input).map((firing) => firing.at)
}

/** As `expandSchedule`, with each firing's clock slot. */
export function expandScheduleFirings(input: ExpandInput): ScheduledFiring[] {
  const { schedule, startDate, endDate, timeZone, from, to, maxResults } = input
  const zone = timeZone || 'UTC'

  const start = parseCivilDate(startDate)
  if (!start) return []
  const end = endDate ? parseCivilDate(endDate) : null

  const windowStart = DateTime.fromJSDate(from, { zone })
  const windowEnd = DateTime.fromJSDate(to, { zone })
  const firstDay = {
    year: windowStart.year,
    month: windowStart.month,
    day: windowStart.day,
  }

  const results: ScheduledFiring[] = []
  for (const day of scheduleDays(schedule, start, firstDay, end)) {
    const midnight = DateTime.fromObject(day, { zone })
    if (!midnight.isValid || midnight > windowEnd) break

    for (const time of schedule.timesOfDay) {
      const [hour, minute] = time
        .split(':')
        .map((part) => Number.parseInt(part, 10))
      const fireAt = midnight.set({ hour, minute, second: 0, millisecond: 0 })
      if (!fireAt.isValid) continue
      const jsDate = fireAt.toJSDate()
      if (jsDate >= from && jsDate < to) {
        // The slot is the time the schedule names, not where luxon placed it:
        // a 2:30 skipped by a daylight-saving change still belongs to 2:30.
        results.push({
          at: jsDate,
          slot: `${civilDate(day)}T${clockTime(time)}`,
        })
      }
    }

    // Keep all instants from this day before sorting, since timesOfDay need not
    // be stored in order. Callers asking only for the next fire can stop here.
    if (maxResults != null && results.length >= maxResults) break
  }

  const sorted = results.sort((a, b) => a.at.getTime() - b.at.getTime())
  return maxResults == null ? sorted : sorted.slice(0, maxResults)
}

/** "YYYY-MM-DD" for a calendar day. */
function civilDate(day: { year: number; month: number; day: number }): string {
  return `${String(day.year).padStart(4, '0')}-${pad2(day.month)}-${pad2(day.day)}`
}

/** A stored "H:mm" or "HH:mm" time as "HH:mm", so one clock time has one slot. */
function clockTime(time: string): string {
  const [hour = '', minute = ''] = time.split(':')
  return `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}
