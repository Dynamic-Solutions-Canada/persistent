/**
 * The account time zone contract.
 *
 * Every reminder's schedule is clock time in its owner's account zone, and the
 * server turns it into firing instants there. A zone the runtime cannot use
 * empties every schedule the account owns (expansion yields nothing), so a zone
 * is checked before it is stored. The check uses `Intl`, the standard library
 * both runtimes share, so the browser and the server agree on what is usable.
 */
import { z } from 'zod'

/** Longest IANA zone id accepted. Real ids are well under this. */
const TIME_ZONE_MAX_LENGTH = 64

/** Whether `value` names a time zone this runtime knows, such as "America/Toronto". */
export function isValidTimeZone(value: string | null | undefined): boolean {
  if (!value || value.length > TIME_ZONE_MAX_LENGTH) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

/** An IANA time zone id, rejected when the runtime does not know it. */
export const timeZoneSchema = z
  .string()
  .max(TIME_ZONE_MAX_LENGTH)
  .refine(isValidTimeZone, { message: 'Choose a valid time zone.' })

/**
 * The zone a sign-in reports from its device. It only seeds a new account, so a
 * zone the runtime does not know is dropped rather than failing the sign-in: an
 * older client could send a platform id such as "Eastern Standard Time".
 */
export const signInTimeZoneSchema = timeZoneSchema.optional().catch(undefined)
