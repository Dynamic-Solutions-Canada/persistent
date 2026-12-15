/**
 * Wall-clock time in a named time zone, for the parts of the app that work in
 * the account's zone rather than this device's.
 *
 * A reminder's schedule ("9:00 every weekday", "Dec 15 at 2:36 PM") is clock time
 * in the account's time zone, and the server turns it into instants there
 * (`apps/api/src/lib/schedule-expand.ts`). A device can sit in another zone (a
 * phone in Toronto on a Lagos account), so anything here that works out *when* a
 * schedule fires has to use the account's zone, never the device clock, or it
 * disagrees with the alarm the server arms. Showing the resulting instant is a
 * separate step and always uses this device's own clock (`lib/datetime.ts`).
 *
 * Placing a time on a day goes through luxon exactly as the server does, so a
 * time skipped or repeated by a daylight-saving change lands on the same instant
 * on both sides.
 */
import { isValidTimeZone, type CivilDate } from '@persistent/shared'
import { DateTime } from 'luxon'

/** This device's IANA time zone, or UTC when the runtime cannot say. */
export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/**
 * The zone to compute in: the account's when it is usable, otherwise this
 * device's (a profile not loaded yet, or a zone this runtime does not know,
 * which would make luxon return invalid dates).
 */
function zoneOrDevice(zone: string | undefined): string {
  return zone && isValidTimeZone(zone) ? zone : deviceTimeZone()
}

/** The calendar day `now` falls on in `zone`. */
export function civilDayIn(now: Date, zone?: string): CivilDate {
  const local = DateTime.fromJSDate(now, { zone: zoneOrDevice(zone) })
  return { year: local.year, month: local.month, day: local.day }
}

/** The calendar day `now` falls on in `zone`, as "YYYY-MM-DD". */
export function calendarDateIn(now: Date, zone?: string): string {
  const day = civilDayIn(now, zone)
  return `${day.year}-${pad(day.month)}-${pad(day.day)}`
}

/** The clock time `now` shows in `zone`, as "HH:mm". */
export function timeOfDayIn(now: Date, zone?: string): string {
  const local = DateTime.fromJSDate(now, { zone: zoneOrDevice(zone) })
  return `${pad(local.hour)}:${pad(local.minute)}`
}

/**
 * The instant a "HH:mm" clock time on `day` happens in `zone`, or null when the
 * time is malformed. Mirrors `expandSchedule` on the server line for line.
 */
export function instantAt(
  day: CivilDate,
  hhmm: string,
  zone?: string,
): Date | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm)
  if (!match) return null

  const midnight = DateTime.fromObject(day, { zone: zoneOrDevice(zone) })
  if (!midnight.isValid) return null

  const fireAt = midnight.set({
    hour: Number(match[1]),
    minute: Number(match[2]),
    second: 0,
    millisecond: 0,
  })
  return fireAt.isValid ? fireAt.toJSDate() : null
}

/**
 * Whether two zones keep the same clock, judged by their UTC offsets across the
 * coming year. Names alone are not enough: a browser may report an alias
 * (`Asia/Calcutta` for `Asia/Kolkata`), and Toronto and New York are different
 * names for one clock, so asking someone to "switch" between them would nag for
 * nothing.
 */
export function zonesKeepSameClock(
  first: string,
  second: string,
  now: Date = new Date(),
): boolean {
  if (first === second) return true
  if (!isValidTimeZone(first) || !isValidTimeZone(second)) return false

  // Four samples a season apart catch any daylight-saving difference.
  for (let quarter = 0; quarter < 4; quarter += 1) {
    const sample = DateTime.fromJSDate(now).plus({ months: quarter * 3 })
    const firstOffset = sample.setZone(first).offset
    const secondOffset = sample.setZone(second).offset
    if (firstOffset !== secondOffset) return false
  }
  return true
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}
