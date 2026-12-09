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

/**
 * The firing instants of a schedule inside [from, to), in ascending order. The
 * shared `scheduleDays` decides which calendar days fire; this places each time
 * of day on those days in the user's zone.
 */
export function expandSchedule(input: ExpandInput): Date[] {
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

  const results: Date[] = []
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
        results.push(jsDate)
      }
    }

    // Keep all instants from this day before sorting, since timesOfDay need not
    // be stored in order. Callers asking only for the next fire can stop here.
    if (maxResults != null && results.length >= maxResults) break
  }

  const sorted = results.sort((a, b) => a.getTime() - b.getTime())
  return maxResults == null ? sorted : sorted.slice(0, maxResults)
}
