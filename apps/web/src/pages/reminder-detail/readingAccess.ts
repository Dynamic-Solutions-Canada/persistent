/**
 * What the reading view may show and do for one reminder, whether the signed-in
 * person owns it or it was shared with them. Owned and received reminders render
 * through the same view (`ReminderDetailPage`); this is the one place their
 * differences are decided, so the view itself never branches on ownership.
 */
import type { Reminder, SharedReminder } from '@persistent/shared'

export interface ReadingAccess {
  /** The definition to show: the owner's own, or the copy a share carries. */
  reminder: Reminder
  /** Present when the reminder was shared with this person. */
  received: {
    ownerName: string
    /** The next firing for this person, computed by the server in the owner's zone. */
    nextScheduledFor: string | null
  } | null
  /** Title, note body and checklist definition may be edited. */
  canEdit: boolean
  /** Checklist items may be ticked (everyone but view-only recipients). */
  canTick: boolean
}

/**
 * Resolve access for `id`, or null when the reminder is neither owned nor shared
 * with this person (still loading, deleted, or no longer shared).
 */
export function readingAccess(
  id: string | undefined,
  owned: readonly Reminder[] | undefined,
  received: readonly SharedReminder[] | undefined,
): ReadingAccess | null {
  const own = owned?.find((reminder) => reminder.id === id)
  if (own) {
    return {
      reminder: own,
      received: null,
      canEdit: true,
      canTick: true,
    }
  }

  const share = received?.find((item) => item.id === id)
  if (!share?.editableReminder) return null
  return {
    reminder: share.editableReminder,
    received: {
      ownerName: share.ownerName,
      nextScheduledFor: share.nextScheduledFor,
    },
    canEdit: share.permission === 'EDIT',
    canTick: share.permission !== 'VIEW',
  }
}
