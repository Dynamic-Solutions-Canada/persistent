/**
 * Times as an assistant sees them. Every instant in a tool result is given both
 * as ISO 8601 UTC and as wall-clock time in the user's own time zone (with the
 * zone name), and every time a tool accepts may be either an ISO instant with an
 * offset or a local `YYYY-MM-DDTHH:mm` read in the user's zone, so an assistant
 * never has to guess which zone the user means.
 */
import { DateTime } from 'luxon'
import { prisma } from '../prisma.js'
import { badRequest } from '../http-error.js'

/** The user's IANA time zone, falling back to UTC when unknown or invalid. */
export async function userTimeZone(userId: string): Promise<string> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { timeZone: true },
  })
  return validTimeZone(user?.timeZone)
}

/** `zone` itself, or UTC when it is missing or not a known IANA zone. */
export function validTimeZone(zone: string | null | undefined): string {
  return zone && DateTime.now().setZone(zone).isValid ? zone : 'UTC'
}

/** An instant for a tool result: UTC ISO plus local wall-clock time. */
export interface PresentedTime {
  utc: string
  local: string
}

/** Present an instant (or null) in the user's zone. */
export function presentTime(
  value: Date | string | null | undefined,
  zone: string,
): PresentedTime | null {
  if (value == null) return null
  const instant =
    typeof value === 'string'
      ? DateTime.fromISO(value, { zone: 'utc' })
      : DateTime.fromJSDate(value, { zone: 'utc' })
  if (!instant.isValid) return null
  return {
    utc: instant.toISO({ suppressMilliseconds: true }) ?? String(value),
    local: instant.setZone(zone).toFormat("yyyy-MM-dd'T'HH:mm"),
  }
}

/** Today's calendar date (YYYY-MM-DD) in the user's zone. */
export function todayIn(zone: string): string {
  return DateTime.now().setZone(zone).toISODate()!
}

/**
 * Read a time an assistant supplied: an ISO instant with an offset or `Z`, or a
 * local `YYYY-MM-DDTHH:mm[:ss]` in the user's zone.
 *
 * @throws 400 with an explanation when it is neither.
 */
export function parseAgentTime(value: string, zone: string): Date {
  const hasOffset = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value.trim())
  const parsed = hasOffset
    ? DateTime.fromISO(value.trim(), { setZone: true })
    : DateTime.fromISO(value.trim(), { zone })
  if (!parsed.isValid) {
    throw badRequest(
      `"${value}" is not a time. Use an ISO 8601 instant such as 2026-12-09T14:30:00Z, or local time in the user's zone (${zone}) such as 2026-12-09T09:30.`,
    )
  }
  return parsed.toJSDate()
}
