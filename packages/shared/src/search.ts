/**
 * Reminder search: one matching rule for the web (lists held in memory) and the
 * server (paged History), so both find the same reminders.
 *
 * A reminder matches when every word of the query appears somewhere in its
 * title, details, checklist items or medication names (`reminderBodyText`).
 * Matching ignores case and accents ("cafe" finds "Café") and is by substring,
 * not whole words, so Chinese and Japanese, which have no spaces, still match.
 */
import { z } from 'zod'
import {
  reminderBodyText,
  type ReminderType,
  type TypeData,
} from './reminders.js'

/** The fields search reads from a reminder. */
export interface SearchableReminder {
  title: string
  details: string | null
  type: ReminderType
  typeData: TypeData
}

/** Lower-case, accent-free form used on both sides of a comparison. */
export function normalizeSearchText(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
}

/** The query's words, normalized; empty when there is nothing to search for. */
export function searchTerms(query: string): string[] {
  return normalizeSearchText(query).split(/\s+/u).filter(Boolean)
}

/** Whether `reminder` matches every term (true for no terms). */
export function reminderMatchesSearch(
  reminder: SearchableReminder,
  terms: readonly string[],
): boolean {
  if (terms.length === 0) return true
  const haystack = normalizeSearchText(
    `${reminder.title}\n${reminderBodyText(reminder)}`,
  )
  return terms.every((term) => haystack.includes(term))
}

/** Longest query search accepts, to bound the server's work. */
export const MAX_SEARCH_QUERY_LENGTH = 200

/** Body for POST /api/occurrences/history/search. */
export const historySearchSchema = z.object({
  q: z.string().max(MAX_SEARCH_QUERY_LENGTH),
  /** The last occurrence id of the previous page; empty or absent for the first. */
  cursor: z.string().max(100).optional(),
})
export type HistorySearchInput = z.infer<typeof historySearchSchema>
