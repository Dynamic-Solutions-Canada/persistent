/**
 * The compact shapes tool results use. They are built from the app's own DTOs
 * (`Reminder`, `Occurrence`), keep only what an assistant needs to answer and
 * act, give every instant in the user's zone, and say per reminder who else it
 * involves and whether it may be deleted.
 *
 * `canChange` is always true for a reminder the user can see. It stays because
 * already installed assistant plugins refuse to write without it.
 */
import {
  medicationList,
  todoItems,
  type Occurrence,
  type Reminder,
} from '@persistent/shared'
import type { AgentAccess } from './access.js'
import { presentTime } from './time.js'

/** One reminder in a list. */
export function presentReminderSummary(
  reminder: Reminder,
  access: AgentAccess,
  zone: string,
) {
  return {
    id: reminder.id,
    title: reminder.title,
    type: reminder.type,
    schedule: reminder.schedule,
    startDate: reminder.startDate,
    endDate: reminder.endDate,
    // The schedule's clock times and dates are in this zone, not always the user's.
    scheduleTimeZone: access.scheduleTimeZone,
    access: access.relation,
    canChange: true,
    canDelete: access.canDelete,
    lastFiring: reminder.lastOccurrence
      ? {
          status: reminder.lastOccurrence.status,
          scheduledFor: presentTime(reminder.lastOccurrence.scheduledFor, zone),
        }
      : null,
    createdByAgent: reminder.createdByAgent,
  }
}

/** One reminder in full, with its version for update_reminder. */
export function presentReminderDetail(
  reminder: Reminder,
  access: AgentAccess,
  zone: string,
  firings: { upcoming: Occurrence[]; nagging: Occurrence[] },
) {
  const isNote = reminder.schedule.kind === 'never'
  const checked = new Set(reminder.checkedItemIds)
  return {
    ...presentReminderSummary(reminder, access, zone),
    details: reminder.details,
    checklist:
      reminder.type === 'TODO'
        ? todoItems(reminder.typeData).map((item) => ({
            id: item.id,
            text: item.text,
            // Only a note keeps ticks on the reminder; a scheduled one ticks per firing.
            ...(isNote ? { checked: checked.has(item.id) } : {}),
          }))
        : undefined,
    medications:
      reminder.type === 'MEDICATION'
        ? medicationList(reminder.typeData)
        : undefined,
    persistence: reminder.persistence,
    escalateAfterMinutes: reminder.escalateAfterMinutes,
    version: reminder.updatedAt,
    upcomingFirings: firings.upcoming.map((firing) =>
      presentOccurrence(firing, access, zone),
    ),
    naggingFirings: firings.nagging.map((firing) =>
      presentOccurrence(firing, access, zone),
    ),
  }
}

/** One firing. */
export function presentOccurrence(
  occurrence: Occurrence,
  access: AgentAccess | undefined,
  zone: string,
) {
  const checked = new Set(occurrence.checkedItemIds)
  return {
    occurrenceId: occurrence.id,
    reminderId: occurrence.reminderId,
    title: occurrence.reminder.title,
    type: occurrence.reminder.type,
    status: occurrence.status,
    scheduledFor: presentTime(occurrence.scheduledFor, zone),
    snoozedUntil: presentTime(occurrence.snoozedUntil, zone),
    completedAt: presentTime(occurrence.acknowledgedAt, zone),
    completedByAgent: occurrence.acknowledgedByAgent,
    checklist:
      occurrence.reminder.type === 'TODO'
        ? todoItems(occurrence.reminder.typeData).map((item) => ({
            id: item.id,
            text: item.text,
            checked: checked.has(item.id),
          }))
        : undefined,
    medications:
      occurrence.reminder.type === 'MEDICATION'
        ? medicationList(occurrence.reminder.typeData)
        : undefined,
    access: access?.relation ?? null,
    canChange: access !== undefined,
  }
}
