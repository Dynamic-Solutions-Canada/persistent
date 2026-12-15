/**
 * Shared selection policy for surfaces that summarize Upcoming. Keeping this
 * beside the schedule preview prevents the Windows widget from growing its own
 * interpretation of notes, completed one-shots, or active occurrences.
 */
import type { Occurrence, Reminder } from '@persistent/shared'
import { compareLastEdited } from './firingOrder.js'
import { isNote } from './notes.js'
import { reminderNextFire } from './schedule-preview.js'

export interface UpcomingReminder {
  reminder: Reminder
  next: Date | null
}

/** A confirmed single firing has no future obligation and belongs in History. */
function isFinished(reminder: Reminder): boolean {
  return (
    (reminder.schedule.kind === 'once' || reminder.schedule.kind === 'none') &&
    reminder.lastOccurrence?.status === 'ACKNOWLEDGED'
  )
}

/**
 * Select reminders shown by Upcoming, ordered by their next fire with paused or
 * exhausted schedules last, and the most recently edited first among reminders
 * that fire at the same moment or not at all. An active occurrence owns its reminder while it is
 * on Current, so the reminder cannot appear on both surfaces at once.
 * `nextById` supplies server-calculated instants for received owner-zone schedules.
 * `timeZone` is the account's, which the viewer's own schedules are written in.
 */
export function selectUpcomingReminders(
  reminders: readonly Reminder[],
  activeOccurrences: readonly Pick<Occurrence, 'reminderId'>[],
  now: Date = new Date(),
  nextById?: ReadonlyMap<string, Date | null>,
  timeZone?: string,
): UpcomingReminder[] {
  const pendingReminderIds = new Set(
    activeOccurrences.map((occurrence) => occurrence.reminderId),
  )

  return (
    reminders
      .filter(
        (reminder) => !isNote(reminder) && !pendingReminderIds.has(reminder.id),
      )
      .map((reminder) => ({
        reminder,
        // Received schedules belong to their owner's time zone. Their exact next
        // instant comes from the server instead of this device's schedule preview.
        next: nextById?.has(reminder.id)
          ? (nextById.get(reminder.id) ?? null)
          : reminderNextFire(reminder, now, timeZone),
      }))
      // A confirmed single firing is finished, unless the reminder was moved to a time
      // still ahead: confirming the old firing after rescheduling a one-off must not
      // hide the new one until it fires.
      .filter((item) => !(isFinished(item.reminder) && item.next === null))
      .sort(
        (left, right) =>
          nextTime(left) - nextTime(right) ||
          compareLastEdited(left.reminder, right.reminder),
      )
  )
}

/**
 * When an Upcoming item next fires, for sorting: reminders with nothing ahead sort
 * last. Two of those subtract to NaN, which is falsy, so the comparator falls
 * through to the last-edited rule for them as it does for an exact tie.
 */
function nextTime(item: UpcomingReminder): number {
  return item.next?.getTime() ?? Infinity
}
