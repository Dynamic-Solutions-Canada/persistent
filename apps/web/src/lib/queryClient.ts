import { tr } from '../localization/i18n.js'
/**
 * Shared TanStack Query client + offline support.
 *
 * Live updates arrive over WebSocket and invalidate these caches: components
 * must not poll. For offline use the query cache is persisted to localStorage
 * (see persistQuery.ts) and mutations are registered with *defaults* here so a
 * mutation queued while offline can be replayed after a reload + reconnect
 * and a successful account check (auth/sessionNetwork.ts)
 * (`resumePausedMutations`). Reminder writes also apply optimistically so the UI
 * reflects them immediately, even with no network.
 */
import { QueryClient, QueryCache, MutationCache } from '@tanstack/react-query'
import {
  toReminderSounds,
  withTodoItem,
  withoutTodoItem,
  withTodoItemText,
  withTodoOrder,
  type AddTodoItemInput,
  type Announcement,
  type CheckItemInput,
  type HideCheckedInput,
  type Occurrence,
  type Reminder,
  type ReminderContentInput,
  type ReminderCreateInput,
  type ReminderInput,
  type RenameTodoItemInput,
  type ReorderTodoItemsInput,
  type SnoozeInput,
  type UndoDoneInput,
} from '@persistent/shared'
import { extractErrorMessage } from '../localization/errorMessage.js'
import { apiFetch } from './apiClient.js'
import { isShownByForm } from './formErrors.js'
import { notify } from './toast.js'
import {
  checkedItems,
  optimisticChecklistChange,
  rollbackChecklistChange,
  updateSharedReminder,
  type ChecklistSnapshot,
} from './checklistCache.js'

// Persisted entries are dropped once garbage-collected, so keep them around long
// enough to outlive offline stretches (must be >= the persister maxAge).
const OFFLINE_GC_TIME = 1000 * 60 * 60 * 24 * 7 // 7 days

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      gcTime: OFFLINE_GC_TIME,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
  // Surface background failures cleanly instead of swallowing them. Offline-paused
  // mutations don't error, so this only fires on genuine failures.
  queryCache: new QueryCache({
    onError: (error, query) => {
      // Optional public catalogs keep their last-good content when refresh fails.
      if (query.meta?.silentError) {
        console.warn(
          'Optional public data refresh failed; retaining offline content.',
          {
            query: query.queryKey[0],
            reason: error.name,
          },
        )
        return
      }
      notify(extractErrorMessage(error, tr("Couldn't load data.")), 'danger')
    },
  }),
  mutationCache: new MutationCache({
    onError: (error, variables) => {
      // A form waiting for this write shows the failure itself.
      if (isShownByForm(variables)) return
      notify(extractErrorMessage(error, tr('Something went wrong.')), 'danger')
    },
  }),
})

export const queryKeys = {
  auth: ['auth'] as const,
  announcements: ['announcements'] as const,
  connectedApps: ['connected-apps'] as const,
  promotedApps: ['promoted-apps'] as const,
  reminders: ['reminders'] as const,
  receivedShares: ['shares', 'received'] as const,
  requests: ['requests'] as const,
  assignmentsSent: ['assignments', 'sent'] as const,
  assignmentsReceived: ['assignments', 'received'] as const,
  occurrencesActive: ['occurrences', 'active'] as const,
  occurrencesUpcoming: ['occurrences', 'upcoming'] as const,
  occurrencesHistory: ['occurrences', 'history'] as const,
}

export const mutationKeys = {
  viewAnnouncement: ['announcements', 'viewed'] as const,
  createReminder: ['reminders', 'create'] as const,
  updateReminder: ['reminders', 'update'] as const,
  updateReminderContent: ['reminders', 'update-content'] as const,
  deleteReminder: ['reminders', 'delete'] as const,
  ackOccurrence: ['occurrences', 'ack'] as const,
  undoDoneOccurrence: ['occurrences', 'undo-done'] as const,
  snoozeOccurrence: ['occurrences', 'snooze'] as const,
  silenceOccurrence: ['occurrences', 'silence'] as const,
  checkOccurrenceItem: ['occurrences', 'check'] as const,
  checkReminderItem: ['reminders', 'check'] as const,
  addTodoItem: ['reminders', 'add-item'] as const,
  removeTodoItem: ['reminders', 'remove-item'] as const,
  reorderTodoItems: ['reminders', 'reorder-items'] as const,
  renameTodoItem: ['reminders', 'rename-item'] as const,
  hideCheckedItems: ['reminders', 'hide-checked'] as const,
}

let tempCounter = 0
function tempId(): string {
  tempCounter += 1
  return `temp-${Date.now()}-${tempCounter}`
}

/** Build a stand-in Reminder for the optimistic cache; replaced on refetch. */
function optimisticReminder(input: ReminderInput, id = tempId()): Reminder {
  const now = new Date().toISOString()
  return {
    id,
    title: input.title,
    details: input.details ?? null,
    type: input.type ?? 'NONE',
    typeData: input.typeData ?? {},
    schedule: input.schedule,
    persistence: input.persistence ?? 'PERSISTENT',
    soundIntervalSeconds: input.soundIntervalSeconds ?? null,
    // ReminderInput is the *input* side of the schema, so each tone is optional
    // there; this is the parsed shape, so run it through the same coercion.
    sounds: toReminderSounds(input.sounds),
    shadeProminence: input.shadeProminence ?? 'INHERIT',
    escalateAfterMinutes: input.escalateAfterMinutes ?? null,
    escalateAtTime: input.escalateAtTime ?? null,
    escalateEmail: input.escalateEmail ?? null,
    escalateEmailMessage: input.escalateEmailMessage ?? null,
    escalateEmailAfterMinutes: input.escalateEmailAfterMinutes ?? null,
    active: input.active ?? true,
    startDate: input.startDate,
    endDate: input.endDate ?? null,
    // A create/update never carries ticks: a new note starts unticked, and an
    // edit's optimistic row is replaced by the server's on settle. (The server
    // also clears these whenever the reminder is not a note.)
    checkedItemIds: [],
    // Likewise not a form field: a new checklist starts expanded, and an edit's
    // optimistic row carries the stored value over (see the update default).
    hideCheckedItems: false,
    // The editor always states it; anything else creating a reminder (which
    // leaves the choice to the server) shows guarded until the server's row lands.
    confirmDone: input.confirmDone ?? true,
    lastOccurrence: null,
    shareCount: 0,
    invitationCount: 0,
    // Only the server records who created a reminder; a person is creating this one.
    createdByAgent: null,
    createdAt: now,
    updatedAt: now,
  }
}

interface RemindersSnapshot extends ChecklistSnapshot<Reminder> {
  previous?: Reminder[]
}

interface OccurrencesSnapshot extends ChecklistSnapshot<Occurrence> {
  previous?: Occurrence[]
}

/**
 * Register mutation defaults so queued-while-offline mutations carry their own
 * mutationFn (needed to resume after a reload) and reminder writes update the
 * cache optimistically. Call once at startup, before rendering.
 */
export function registerMutationDefaults(): void {
  queryClient.setMutationDefaults(mutationKeys.viewAnnouncement, {
    mutationFn: ({ id }: { id: string }) =>
      apiFetch(`/api/announcements/${encodeURIComponent(id)}/viewed`, {
        method: 'POST',
      }),
    onMutate: async ({ id }: { id: string }) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.announcements })
      queryClient.setQueryData<Announcement[]>(
        queryKeys.announcements,
        (list) => (list ?? []).filter((announcement) => announcement.id !== id),
      )
    },
    onSettled: () =>
      void queryClient.invalidateQueries({ queryKey: queryKeys.announcements }),
  })

  const reminders = () =>
    queryClient.getQueryData<Reminder[]>(queryKeys.reminders)
  const invalidateReminders = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.reminders })
    void queryClient.invalidateQueries({ queryKey: queryKeys.receivedShares })
  }
  const rollback = (
    _e: unknown,
    _v: unknown,
    ctx: RemindersSnapshot | undefined,
  ) => {
    if (ctx?.previous)
      queryClient.setQueryData(queryKeys.reminders, ctx.previous)
    if (ctx?.checklist)
      rollbackChecklistChange(
        queryClient,
        queryKeys.reminders,
        queryKeys.receivedShares,
        ctx,
      )
  }
  // Declared up here, not inline: an inline arrow annotating its variables param
  // as `unknown` pins the mutation's inferred variables type to `unknown` too.
  const rollbackOccurrences = (
    _e: unknown,
    _v: unknown,
    ctx: OccurrencesSnapshot | undefined,
  ) => {
    if (ctx?.previous)
      queryClient.setQueryData(queryKeys.occurrencesActive, ctx.previous)
    if (ctx?.checklist)
      rollbackChecklistChange(
        queryClient,
        queryKeys.occurrencesActive,
        queryKeys.receivedShares,
        ctx,
      )
  }

  queryClient.setMutationDefaults(mutationKeys.createReminder, {
    mutationFn: (input: ReminderCreateInput) =>
      apiFetch<{ reminder: Reminder; failedInvitations: string[] }>(
        '/api/reminders',
        { method: 'POST', body: JSON.stringify(input) },
      ),
    onMutate: async (
      input: ReminderCreateInput,
    ): Promise<RemindersSnapshot> => {
      await queryClient.cancelQueries({ queryKey: queryKeys.reminders })
      const previous = reminders()
      queryClient.setQueryData<Reminder[]>(queryKeys.reminders, [
        optimisticReminder(input),
        ...(previous ?? []),
      ])
      return { previous }
    },
    onError: rollback,
    onSettled: invalidateReminders,
  })

  queryClient.setMutationDefaults(mutationKeys.updateReminder, {
    // The server version captured on opening survives offline queueing.
    // clientEditedAt is retained for older queued mutations without a version.
    mutationFn: ({
      id,
      input,
      editedAt,
      expectedUpdatedAt,
    }: {
      id: string
      input: ReminderInput
      editedAt?: string
      expectedUpdatedAt?: string
    }) =>
      apiFetch<{ reminder: Reminder }>(`/api/reminders/${id}`, {
        method: 'PUT',
        body: JSON.stringify({
          ...input,
          expectedUpdatedAt,
          clientEditedAt: editedAt ?? new Date().toISOString(),
        }),
      }),
    onMutate: async ({
      id,
      input,
    }: {
      id: string
      input: ReminderInput
      editedAt?: string
      expectedUpdatedAt?: string
    }): Promise<RemindersSnapshot> => {
      const update = (r: Reminder): Reminder =>
        r.id === id
          ? {
              ...r,
              ...optimisticReminder(input, id),
              // Only server responses supply conflict tokens; never invent one locally.
              createdAt: r.createdAt,
              updatedAt: r.updatedAt,
              checkedItemIds:
                input.schedule.kind === 'never' ? r.checkedItemIds : [],
              hideCheckedItems: r.hideCheckedItems,
              shareCount: r.shareCount,
              invitationCount: r.invitationCount,
              createdByAgent: r.createdByAgent,
            }
          : r
      return optimisticChecklistChange<Reminder>(
        queryClient,
        queryKeys.reminders,
        queryKeys.receivedShares,
        update,
        // Full recipient projections include schedule/firing data computed by the server.
        (share) => share,
      )
    },
    onError: rollback,
    onSettled: invalidateReminders,
  })

  // Inline reading edits touch only title or note body. Preserve the other fields
  // in the optimistic row, matching the focused server PATCH.
  queryClient.setMutationDefaults(mutationKeys.updateReminderContent, {
    mutationFn: ({ id, arg }: { id: string; arg: ReminderContentInput }) =>
      apiFetch(`/api/reminders/${id}/content`, {
        method: 'PATCH',
        body: JSON.stringify(arg),
      }),
    onMutate: async ({
      id,
      arg,
    }: {
      id: string
      arg: ReminderContentInput
    }): Promise<RemindersSnapshot> => {
      const update = (reminder: Reminder): Reminder =>
        reminder.id === id
          ? {
              ...reminder,
              ...(arg.title !== undefined ? { title: arg.title } : {}),
              ...(arg.details !== undefined ? { details: arg.details } : {}),
            }
          : reminder
      return optimisticChecklistChange<Reminder>(
        queryClient,
        queryKeys.reminders,
        queryKeys.receivedShares,
        update,
        (share) =>
          share.id === id ? updateSharedReminder(share, update) : share,
      )
    },
    onError: rollback,
    onSettled: invalidateReminders,
  })

  queryClient.setMutationDefaults(mutationKeys.deleteReminder, {
    mutationFn: (id: string) =>
      apiFetch(`/api/reminders/${id}`, { method: 'DELETE' }),
    onMutate: async (id: string): Promise<RemindersSnapshot> => {
      await queryClient.cancelQueries({ queryKey: queryKeys.reminders })
      const previous = reminders()
      queryClient.setQueryData<Reminder[]>(
        queryKeys.reminders,
        (previous ?? []).filter((r) => r.id !== id),
      )
      return { previous }
    },
    onError: rollback,
    onSettled: invalidateReminders,
  })

  // A note's checklist ticks the *reminder*, not an occurrence: a note has none
  // (docs/notification-behavior.md §7). Same optimistic treatment as the
  // occurrence toggle, and the same idempotent per-item replay offline.
  queryClient.setMutationDefaults(mutationKeys.checkReminderItem, {
    mutationFn: ({ id, arg }: { id: string; arg: CheckItemInput }) =>
      apiFetch(`/api/reminders/${id}/check`, {
        method: 'POST',
        body: JSON.stringify(arg),
      }),
    onMutate: async ({
      id,
      arg,
    }: {
      id: string
      arg: CheckItemInput
    }): Promise<RemindersSnapshot> => {
      const update = (reminder: Reminder) => {
        if (reminder.id !== id) return reminder
        return {
          ...reminder,
          checkedItemIds: checkedItems(
            reminder.checkedItemIds,
            arg.itemId,
            arg.checked,
          ),
        }
      }

      return optimisticChecklistChange<Reminder>(
        queryClient,
        queryKeys.reminders,
        queryKeys.receivedShares,
        update,
        (share) =>
          share.id === id ? updateSharedReminder(share, update) : share,
      )
    },
    onError: rollback,
    onSettled: invalidateReminders,
  })

  // Adding an item from the reading dialog writes the reminder's definition, so it applies to
  // the same cache the checklist is drawn from. Optimistic because the add row stays
  // open for the next line: the item the user just typed has to be on the list
  // before they type the next one, or they lose their place. `withTodoItem` skips an
  // id the list already carries, mirroring the endpoint, so a replay can't double it.
  queryClient.setMutationDefaults(mutationKeys.addTodoItem, {
    mutationFn: ({ id, arg }: { id: string; arg: AddTodoItemInput }) =>
      apiFetch(`/api/reminders/${id}/items`, {
        method: 'POST',
        body: JSON.stringify(arg),
      }),
    onMutate: async ({
      id,
      arg,
    }: {
      id: string
      arg: AddTodoItemInput
    }): Promise<RemindersSnapshot> => {
      const update = (reminder: Reminder) =>
        reminder.id === id
          ? { ...reminder, typeData: withTodoItem(reminder.typeData, arg) }
          : reminder

      return optimisticChecklistChange<Reminder>(
        queryClient,
        queryKeys.reminders,
        queryKeys.receivedShares,
        update,
        (share) =>
          share.id === id ? updateSharedReminder(share, update) : share,
      )
    },
    onError: rollback,
    onSettled: invalidateReminders,
  })

  queryClient.setMutationDefaults(mutationKeys.removeTodoItem, {
    mutationFn: ({ id, itemId }: { id: string; itemId: string }) =>
      apiFetch(`/api/reminders/${id}/items/${encodeURIComponent(itemId)}`, {
        method: 'DELETE',
      }),
    onMutate: async ({
      id,
      itemId,
    }: {
      id: string
      itemId: string
    }): Promise<RemindersSnapshot> => {
      const update = (reminder: Reminder) =>
        reminder.id === id
          ? {
              ...reminder,
              typeData: withoutTodoItem(reminder.typeData, itemId),
              checkedItemIds: reminder.checkedItemIds.filter(
                (checkedId) => checkedId !== itemId,
              ),
            }
          : reminder

      return optimisticChecklistChange<Reminder>(
        queryClient,
        queryKeys.reminders,
        queryKeys.receivedShares,
        update,
        (share) =>
          share.id === id ? updateSharedReminder(share, update) : share,
      )
    },
    onError: rollback,
    onSettled: invalidateReminders,
  })

  // Reordering writes the definition too, and applies to the same cache the checklist
  // is drawn from. The card has already shown the new order under the user's finger, so
  // this is what stops it flicking back to the old one before the server answers.
  // `withTodoOrder` is the same ranking rule the endpoint applies, so the optimistic
  // result and the stored one agree.
  queryClient.setMutationDefaults(mutationKeys.reorderTodoItems, {
    mutationFn: ({ id, arg }: { id: string; arg: ReorderTodoItemsInput }) =>
      apiFetch(`/api/reminders/${id}/items/order`, {
        method: 'POST',
        body: JSON.stringify(arg),
      }),
    onMutate: async ({
      id,
      arg,
    }: {
      id: string
      arg: ReorderTodoItemsInput
    }): Promise<RemindersSnapshot> => {
      const update = (reminder: Reminder) =>
        reminder.id === id
          ? {
              ...reminder,
              typeData: withTodoOrder(reminder.typeData, arg.itemIds),
            }
          : reminder

      return optimisticChecklistChange<Reminder>(
        queryClient,
        queryKeys.reminders,
        queryKeys.receivedShares,
        update,
        (share) =>
          share.id === id ? updateSharedReminder(share, update) : share,
      )
    },
    onError: rollback,
    onSettled: invalidateReminders,
  })

  // Renaming an item is the third write to the same list, and the one the user is
  // literally watching as they type: applied optimistically so the row reads back what
  // they wrote rather than flicking to the stored text and back.
  queryClient.setMutationDefaults(mutationKeys.renameTodoItem, {
    mutationFn: ({
      id,
      itemId,
      arg,
    }: {
      id: string
      itemId: string
      arg: RenameTodoItemInput
    }) =>
      apiFetch(`/api/reminders/${id}/items/${itemId}`, {
        method: 'POST',
        body: JSON.stringify(arg),
      }),
    onMutate: async ({
      id,
      itemId,
      arg,
    }: {
      id: string
      itemId: string
      arg: RenameTodoItemInput
    }): Promise<RemindersSnapshot> => {
      const update = (reminder: Reminder) =>
        reminder.id === id
          ? {
              ...reminder,
              typeData: withTodoItemText(reminder.typeData, itemId, arg.text),
            }
          : reminder

      return optimisticChecklistChange<Reminder>(
        queryClient,
        queryKeys.reminders,
        queryKeys.receivedShares,
        update,
        (share) =>
          share.id === id ? updateSharedReminder(share, update) : share,
      )
    },
    onError: rollback,
    onSettled: invalidateReminders,
  })

  // Collapsing a checklist is a view state, but a *shared* one: it is stored so
  // it follows the user between devices. Optimistic for the same reason ticking
  // is: the button sits right next to the checkboxes and must respond instantly.
  queryClient.setMutationDefaults(mutationKeys.hideCheckedItems, {
    mutationFn: ({ id, arg }: { id: string; arg: HideCheckedInput }) =>
      apiFetch(`/api/reminders/${id}/hide-checked`, {
        method: 'POST',
        body: JSON.stringify(arg),
      }),
    onMutate: async ({
      id,
      arg,
    }: {
      id: string
      arg: HideCheckedInput
    }): Promise<RemindersSnapshot> => {
      const update = (reminder: Reminder) =>
        reminder.id === id
          ? { ...reminder, hideCheckedItems: arg.hidden }
          : reminder
      return optimisticChecklistChange<Reminder>(
        queryClient,
        queryKeys.reminders,
        queryKeys.receivedShares,
        update,
        (share) =>
          share.id === id ? updateSharedReminder(share, update) : share,
      )
    },
    onError: rollback,
    onSettled: invalidateReminders,
  })

  const invalidateOccurrences = () => {
    void queryClient.invalidateQueries({
      queryKey: queryKeys.occurrencesActive,
    })
    void queryClient.invalidateQueries({
      queryKey: queryKeys.occurrencesUpcoming,
    })
    void queryClient.invalidateQueries({ queryKey: queryKeys.receivedShares })
  }

  queryClient.setMutationDefaults(mutationKeys.ackOccurrence, {
    mutationFn: ({ id }: { id: string; arg: void }) =>
      apiFetch(`/api/occurrences/${id}/ack`, { method: 'POST' }),
    onSettled: () => {
      invalidateOccurrences()
      // Refresh History after completion and reconcile a single-firing
      // reminder's place in Upcoming, including after a failed request.
      void queryClient.invalidateQueries({
        queryKey: queryKeys.occurrencesHistory,
      })
      void queryClient.invalidateQueries({ queryKey: queryKeys.reminders })
    },
  })

  queryClient.setMutationDefaults(mutationKeys.undoDoneOccurrence, {
    mutationFn: ({ id, arg }: { id: string; arg: UndoDoneInput }) =>
      apiFetch(`/api/occurrences/${id}/undo-done`, {
        method: 'POST',
        body: JSON.stringify(arg),
      }),
    onSettled: () => {
      invalidateOccurrences()
      void queryClient.invalidateQueries({
        queryKey: queryKeys.occurrencesHistory,
      })
      void queryClient.invalidateQueries({ queryKey: queryKeys.reminders })
    },
  })

  queryClient.setMutationDefaults(mutationKeys.snoozeOccurrence, {
    mutationFn: ({ id, arg }: { id: string; arg: SnoozeInput | number }) =>
      // Mutations saved offline by the previous build held a bare minute count.
      apiFetch(`/api/occurrences/${id}/snooze`, {
        method: 'POST',
        body: JSON.stringify(typeof arg === 'number' ? { minutes: arg } : arg),
      }),
    onSettled: invalidateOccurrences,
  })

  queryClient.setMutationDefaults(mutationKeys.silenceOccurrence, {
    mutationFn: ({ id }: { id: string; arg: void }) =>
      apiFetch(`/api/occurrences/${id}/silence`, { method: 'POST' }),
    onSettled: invalidateOccurrences,
  })

  // Ticking a checklist item is the one occurrence action the user does *while
  // deciding*, often several in a row, so it updates the cache optimistically:
  // a checkbox that waits for a round trip feels broken. Queued offline it
  // replays as an idempotent per-item toggle (see checkItemInputSchema).
  queryClient.setMutationDefaults(mutationKeys.checkOccurrenceItem, {
    mutationFn: ({ id, arg }: { id: string; arg: CheckItemInput }) =>
      apiFetch(`/api/occurrences/${id}/check`, {
        method: 'POST',
        body: JSON.stringify(arg),
      }),
    onMutate: async ({
      id,
      arg,
    }: {
      id: string
      arg: CheckItemInput
    }): Promise<OccurrencesSnapshot> => {
      return optimisticChecklistChange<Occurrence>(
        queryClient,
        queryKeys.occurrencesActive,
        queryKeys.receivedShares,
        (occurrence) =>
          occurrence.id === id
            ? {
                ...occurrence,
                checkedItemIds: checkedItems(
                  occurrence.checkedItemIds,
                  arg.itemId,
                  arg.checked,
                ),
              }
            : occurrence,
        (share) => ({
          ...share,
          activeFirings: share.activeFirings.map((firing) =>
            firing.id === id
              ? {
                  ...firing,
                  checkedItemIds: checkedItems(
                    firing.checkedItemIds,
                    arg.itemId,
                    arg.checked,
                  ),
                }
              : firing,
          ),
        }),
      )
    },
    onError: rollbackOccurrences,
    onSettled: invalidateOccurrences,
  })
}
