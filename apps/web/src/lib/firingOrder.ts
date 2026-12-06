/**
 * How pending firings are ordered wherever more than one is shown at once — the
 * main list's attention cards and a reminder's detail view. Shared so the two
 * can't drift, the same way `firingTone.ts` shares how loudly they present.
 *
 * **Newest first.** The firing that just arrived is the one the user is reacting
 * to, so it belongs at the top rather than under something they have already
 * looked at and left. This is a deliberate reversal of "most overdue first": age
 * is what the nag itself is for — an old unconfirmed firing keeps nagging until
 * it is confirmed, so it does not also need to hold the top of the list.
 *
 * Escalations still come first regardless of age. An escalated firing is ringing
 * an alarm right now, which is the one case where urgency outranks recency (it is
 * also the only firing that gets a loud card — see `firingTone.ts`).
 *
 * **An edit counts too, on the lists.** Where firings of different reminders share
 * a list ([compareListFirings]), the one edited last wins a tie: firings that
 * appeared in the same minute (the scheduler stamps each a few milliseconds apart,
 * so an exact tie never happens), and a reminder with no date at all, whose last
 * edit counts as it appearing again. Adding an item to an unscheduled to-do brings
 * it back to the top. The Android shade applies the same rule (`ShadeOrder.kt`).
 */
import type { Occurrence, Reminder } from '@persistent/shared'
import { isUnscheduledFiring } from './occurrenceSchedule.js'

/**
 * When this firing last appeared, as an epoch time.
 *
 * `lastNotifiedAt` first, because `firedAt` is pinned to the *first* fire (the
 * escalation backstop is anchored there), so a snooze revived hours later would
 * otherwise sort as though it were still that old. It falls back through `firedAt`
 * to `scheduledFor` for rows written before the column existed.
 *
 * Never `scheduledFor` on its own where the others exist: an unscheduled firing
 * has no meaningful scheduled time, and an orphaned one is dated to a schedule the
 * reminder has since moved off. Both still *appeared* when they appeared.
 */
export function firingRecency(occurrence: Occurrence): number {
  return Date.parse(
    occurrence.lastNotifiedAt ?? occurrence.firedAt ?? occurrence.scheduledFor,
  )
}

function escalationRank(occurrence: Occurrence): number {
  return occurrence.status === 'ESCALATED' ? 0 : 1
}

/** Sort comparator: escalations first, then most recently fired first. */
export function compareFirings(a: Occurrence, b: Occurrence): number {
  return (
    escalationRank(a) - escalationRank(b) || firingRecency(b) - firingRecency(a)
  )
}

/** One firing on a list, with the reminder whose last edit breaks its ties. */
export interface ListFiring {
  occurrence: Occurrence
  reminder: Pick<Reminder, 'updatedAt' | 'schedule'>
}

const MINUTE_MS = 60_000

/**
 * When a list firing counts as having appeared. A reminder with no date has no
 * moment of its own beyond when it was made or last changed, so its last edit
 * counts as it appearing again; a timed firing keeps [firingRecency].
 */
function listRecency(item: ListFiring): number {
  const appeared = firingRecency(item.occurrence)
  if (!isUnscheduledFiring(item.reminder)) return appeared
  return Math.max(appeared, Date.parse(item.reminder.updatedAt))
}

/**
 * Sort comparator for firings of different reminders (Current, Search): escalations
 * first, then the newest minute first, then the reminder edited last, then the
 * exact moment. Comparing whole minutes keeps the order transitive while letting
 * an edit decide between firings the scheduler stamped moments apart.
 */
export function compareListFirings(a: ListFiring, b: ListFiring): number {
  const escalation = escalationRank(a.occurrence) - escalationRank(b.occurrence)
  if (escalation !== 0) return escalation

  const aRecency = listRecency(a)
  const bRecency = listRecency(b)
  const minute =
    Math.floor(bRecency / MINUTE_MS) - Math.floor(aRecency / MINUTE_MS)
  if (minute !== 0) return minute

  return compareLastEdited(a.reminder, b.reminder) || bRecency - aRecency
}

/** Sort comparator: the reminder edited most recently first. */
export function compareLastEdited(
  a: Pick<Reminder, 'updatedAt'>,
  b: Pick<Reminder, 'updatedAt'>,
): number {
  return Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
}
