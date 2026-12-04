/**
 * TanStack Query hooks for occurrences (the "due now" feed) + ack/snooze.
 * Ack/snooze trigger a server-side cross-device dismiss and use the offline-aware
 * mutation defaults (queued + replayed on reconnect); WS events refresh here.
 */
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query'
import type {
  CheckItemInput,
  Occurrence,
  OccurrenceList,
  SnoozeInput,
  UndoDoneInput,
} from '@persistent/shared'
import { apiFetch } from '../lib/apiClient.js'
import { mutationKeys, queryKeys } from '../lib/queryClient.js'

export function useActiveOccurrences() {
  return useQuery({
    queryKey: queryKeys.occurrencesActive,
    queryFn: async () =>
      (
        await apiFetch<{ occurrences: Occurrence[] }>(
          '/api/occurrences?scope=active',
        )
      ).occurrences,
  })
}

export function useUpcomingOccurrences() {
  return useQuery({
    queryKey: queryKeys.occurrencesUpcoming,
    queryFn: async () =>
      (
        await apiFetch<{ occurrences: Occurrence[] }>(
          '/api/occurrences?scope=upcoming',
        )
      ).occurrences,
  })
}

/**
 * History, a page at a time. Unlike active/upcoming this feed accumulates completed
 * firings (except explicit undo/deletion), so it is the one list that pages rather than
 * loading whole. The cursor is the last occurrence id of the previous page.
 *
 * Pages accumulate in the cache (and so in the persisted offline copy), which is
 * the point: the user keeps what they scrolled, and a fresh visit costs one page
 * instead of the entire history.
 */
export function usePastOccurrences() {
  return useInfiniteQuery({
    queryKey: queryKeys.occurrencesHistory,
    queryFn: async ({ pageParam }) =>
      apiFetch<OccurrenceList>(
        pageParam
          ? `/api/occurrences?scope=history&cursor=${encodeURIComponent(pageParam)}`
          : '/api/occurrences?scope=history',
      ),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  })
}

/**
 * History filtered by a search, paged like History itself. The server applies
 * the same matching rule the web uses for its in-memory lists
 * (`reminderMatchesSearch`). Disabled until there is something to search for.
 */
export function useHistorySearch(query: string) {
  const q = query.trim()
  return useInfiniteQuery({
    // Kept out of the offline cache (`lib/persistQuery.ts`): past searches
    // should not stay readable on the device.
    queryKey: [...queryKeys.occurrencesHistory, 'search', q],
    // POST so the term is in the body, not the URL the server's access log
    // records.
    queryFn: async ({ pageParam }) =>
      apiFetch<OccurrenceList>('/api/occurrences/history/search', {
        method: 'POST',
        body: JSON.stringify({ q, cursor: pageParam || undefined }),
      }),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: q.length > 0,
    // Each pause in typing is a new search; drop old ones soon after.
    gcTime: 60_000,
  })
}

export function useAckOccurrence() {
  return useMutation<unknown, Error, { id: string; arg: void }>({
    mutationKey: mutationKeys.ackOccurrence,
  })
}

export function useSnoozeOccurrence() {
  return useMutation<unknown, Error, { id: string; arg: SnoozeInput }>({
    mutationKey: mutationKeys.snoozeOccurrence,
  })
}

/** Silence an escalation alarm: stop the alarm but keep the reminder nagging. */
export function useSilenceOccurrence() {
  return useMutation<unknown, Error, { id: string; arg: void }>({
    mutationKey: mutationKeys.silenceOccurrence,
  })
}

/**
 * Tick / untick one checklist item on one firing. Ticking everything does not
 * confirm the firing — Done still does that (docs/notification-behavior.md §1a).
 */
export function useCheckOccurrenceItem() {
  return useMutation<unknown, Error, { id: string; arg: CheckItemInput }>({
    mutationKey: mutationKeys.checkOccurrenceItem,
  })
}

/** Reopen the specific completion selected in History. */
export function useUndoDoneOccurrence() {
  return useMutation<unknown, Error, { id: string; arg: UndoDoneInput }>({
    mutationKey: mutationKeys.undoDoneOccurrence,
  })
}
