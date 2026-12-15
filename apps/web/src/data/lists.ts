/**
 * The items each list screen shows, assembled from the cached queries in one
 * place so Current, Upcoming and Notes, and Search (which filters these same
 * lists), always agree on what belongs where. Owned and received reminders are
 * merged here; each item says whether it was shared with this person.
 */
import type { Occurrence, Reminder } from '@persistent/shared'
import { useAuth } from '../auth/useAuth.js'
import { useReminders } from './reminders.js'
import { useActiveOccurrences } from './occurrences.js'
import { useReceivedShares } from './shares.js'
import { compareLastEdited, compareListFirings } from '../lib/firingOrder.js'
import { isNote } from '../lib/notes.js'
import { selectUpcomingReminders } from '../lib/upcomingReminders.js'
import {
  receivedReminderIds,
  receivedReminders,
} from '../lib/receivedReminders.js'

/** One firing on Current, with the reminder it belongs to. */
export interface AttentionItem {
  reminder: Reminder
  occurrence: Occurrence
  received: boolean
}

/** One reminder on Upcoming, with its next firing (null when none). */
export interface UpcomingItem {
  reminder: Reminder
  next: Date | null
  received: boolean
}

/** One note on Notes. */
export interface NoteItem {
  reminder: Reminder
  received: boolean
}

/** A list's items plus the loading state and refresh its screen needs. */
export interface ListState<T> {
  items: T[]
  /** Every query the list depends on has data. */
  ready: boolean
  isLoading: boolean
  refetch: () => Promise<unknown>
}

/**
 * Current: every active firing is its own item (a reminder with several times of
 * day can have more than one pending at once), escalations first, then whatever
 * fired most recently, with the last-edited reminder winning a tie
 * (`lib/firingOrder.ts`).
 */
export function useAttentionList(): ListState<AttentionItem> {
  const reminders = useReminders()
  const active = useActiveOccurrences()
  const received = useReceivedShares()

  const receivedIds = receivedReminderIds(received.data ?? [])
  const reminderById = new Map((reminders.data ?? []).map((r) => [r.id, r]))
  for (const share of received.data ?? []) {
    if (share.editableReminder)
      reminderById.set(share.id, share.editableReminder)
  }
  const items = (active.data ?? [])
    .flatMap((occurrence) => {
      const reminder = reminderById.get(occurrence.reminderId)
      return reminder
        ? [{ reminder, occurrence, received: receivedIds.has(reminder.id) }]
        : []
    })
    .sort(compareListFirings)

  return {
    items,
    ready: Boolean(reminders.data && received.data && active.data),
    isLoading: reminders.isLoading || received.isLoading,
    refetch: () =>
      Promise.all([reminders.refetch(), active.refetch(), received.refetch()]),
  }
}

/**
 * Upcoming: reminders with nothing pending, soonest next firing first. A received
 * reminder's next firing comes from the server, which computes it in the owner's
 * time zone.
 */
export function useUpcomingList(): ListState<UpcomingItem> {
  const reminders = useReminders()
  const active = useActiveOccurrences()
  const received = useReceivedShares()
  // The viewer's own schedules are written in the account's zone, which this
  // device may not share.
  const accountTimeZone = useAuth().user?.timeZone

  const shares = received.data ?? []
  const receivedIds = receivedReminderIds(shares)
  const nextById = new Map(
    shares.map(
      (share) =>
        [
          share.id,
          share.nextScheduledFor ? new Date(share.nextScheduledFor) : null,
        ] as const,
    ),
  )
  const items = selectUpcomingReminders(
    [...(reminders.data ?? []), ...receivedReminders(shares)],
    active.data ?? [],
    new Date(),
    nextById,
    accountTimeZone,
  ).map(({ reminder, next }) => ({
    reminder,
    next,
    received: receivedIds.has(reminder.id),
  }))

  return {
    items,
    ready: Boolean(reminders.data && received.data),
    isLoading: reminders.isLoading || received.isLoading,
    refetch: () =>
      Promise.all([reminders.refetch(), active.refetch(), received.refetch()]),
  }
}

/**
 * Notes: owned and received together, the most recently edited first. A note has
 * no time of its own, so its last edit is what orders it, as Notes' date groups
 * already do ("Date modified").
 */
export function useNotesList(): ListState<NoteItem> {
  const reminders = useReminders()
  const received = useReceivedShares()

  const receivedIds = receivedReminderIds(received.data ?? [])
  const items = [
    ...(reminders.data ?? []),
    ...receivedReminders(received.data ?? []),
  ]
    .filter(isNote)
    .sort(compareLastEdited)
    .map((reminder) => ({ reminder, received: receivedIds.has(reminder.id) }))

  return {
    items,
    ready: Boolean(reminders.data && received.data),
    isLoading: reminders.isLoading || received.isLoading,
    refetch: () => Promise.all([reminders.refetch(), received.refetch()]),
  }
}
