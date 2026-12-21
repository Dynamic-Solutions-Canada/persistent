/**
 * Which actions apply to a reminder occurrence (firing) in which state: Done
 * (ack), and the actions that need a nagging firing (snooze, checklist ticks).
 *
 * Acknowledgement = the user confirming a *nagging* occurrence is done, so it
 * only applies once the occurrence has fired (FIRED / SNOOZED / ESCALATED).
 * Re-acking an already-ACKNOWLEDGED occurrence is an idempotent no-op so client
 * retries (offline-queue drains, native pending-ack drains, double taps) stay
 * safe.
 *
 * PENDING is the subtle case. The native on-device alarm fires at `scheduledFor`,
 * which can be up to one tick (~30s) before the server tick flips the row
 * PENDING -> FIRED; a user who confirms that alarm legitimately acks a still-
 * PENDING occurrence. So a PENDING ack is allowed once the occurrence is *due*
 * (scheduledFor <= now) and rejected only while it is still in the future -- the
 * premature ack that would otherwise mark ACKNOWLEDGED before the fire time and
 * silently cancel the firing on every channel (the tick only fires PENDING, and
 * /api/sync/occurrences stops shipping it so the on-device alarm is cancelled on
 * the next sync). That premature ack is the "reminder didn't go off" failure mode.
 *
 * SUPERSEDED / MISSED are terminal; acking them is meaningless.
 *
 * Snooze and checklist ticks have the same PENDING case and a stricter rest: one
 * that applies to nothing nagging is a no-op rather than an error, because a
 * device drains its queued actions without reading the answer. Dropping the
 * due-PENDING snooze was the "alarm comes straight back after I snooze it" bug
 * (GitHub issue 92): the device believed the snooze was sent, the tick then fired
 * the firing, and the next sync re-armed it at its original, already-passed time.
 */
import type { OccurrenceStatus } from '@persistent/shared'

export type AckDecision = 'apply' | 'noop' | 'reject'

/**
 * What an action that needs a nagging firing (snooze, checklist tick) does to a
 * firing in `status`:
 * - `apply`: it is nagging (FIRED / SNOOZED / ESCALATED), so apply the action.
 * - `fire`: it is due but the tick has not marked it yet, so the caller marks it
 *   fired as part of the action and tells everyone else it came due.
 * - `noop`: not yet due, or finished; return it unchanged.
 */
export type NagActionDecision = 'apply' | 'fire' | 'noop'

/**
 * Whether a firing is due but still PENDING: the device's own alarm has rung it,
 * and the server tick (every 30 seconds) has not flipped it to FIRED yet.
 */
export function isDueUnfired(
  status: OccurrenceStatus,
  scheduledFor: Date,
  now: Date,
): boolean {
  return status === 'PENDING' && scheduledFor.getTime() <= now.getTime()
}

export function ackDecision(
  status: OccurrenceStatus,
  scheduledFor: Date,
  now: Date,
): AckDecision {
  if (status === 'FIRED' || status === 'SNOOZED' || status === 'ESCALATED')
    return 'apply'
  if (status === 'ACKNOWLEDGED') return 'noop'
  if (isDueUnfired(status, scheduledFor, now)) return 'apply'
  return 'reject'
}

/** Decide what a snooze or checklist tick does; see `NagActionDecision`. */
export function nagActionDecision(
  status: OccurrenceStatus,
  scheduledFor: Date,
  now: Date,
): NagActionDecision {
  if (status === 'FIRED' || status === 'SNOOZED' || status === 'ESCALATED')
    return 'apply'
  if (isDueUnfired(status, scheduledFor, now)) return 'fire'
  return 'noop'
}
