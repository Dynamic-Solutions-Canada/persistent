/**
 * Read feeds of firings shared by the REST routes and the agent (MCP) tools:
 * what is nagging now, what is coming up, and paged History with search. Each
 * includes firings of reminders shared with the user, with their personal alert
 * state applied.
 */
import {
  reminderMatchesSearch,
  searchTerms,
  type Occurrence,
  type OccurrenceStatus,
  type TypeData,
} from '@persistent/shared'
import { prisma } from '../prisma.js'
import { toOccurrence } from '../serializers.js'
import { occurrenceForActor } from '../recipient-alert-state.js'

/** Statuses that still need user attention. */
const ACTIVE_STATUSES: OccurrenceStatus[] = ['FIRED', 'ESCALATED', 'SNOOZED']
/** Past entries: handled, expired, or auto-resolved by a newer firing. */
const HISTORY_STATUSES: OccurrenceStatus[] = [
  'ACKNOWLEDGED',
  'MISSED',
  'SUPERSEDED',
]

/**
 * History is the only feed that grows without bound — nothing prunes acknowledged
 * occurrences, so a daily reminder adds 365 rows a year and a three-dose
 * medication ~1,100, each carrying a denormalized copy of its reminder. Active and
 * upcoming answer "what is nagging" and "what is next", which are small by
 * construction, so they still return whole.
 */
const HISTORY_PAGE_SIZE = 50

/** Which feed: nagging now, not yet due, or past. */
export type OccurrenceFeedScope = 'active' | 'upcoming' | 'history'

/** A page of firings; `nextCursor` continues History, and is null otherwise. */
export interface OccurrencePage {
  occurrences: Occurrence[]
  nextCursor: string | null
}

/**
 * Active firings (newest first, up to 200) or upcoming ones (soonest first, up to
 * 100), or one History page from `cursor`.
 */
export async function listOccurrences(
  userId: string,
  scope: OccurrenceFeedScope,
  cursor?: string,
): Promise<OccurrencePage> {
  if (scope === 'history') return historyPage(userId, cursor, null)

  const statusWhere =
    scope === 'upcoming'
      ? { status: 'PENDING' as OccurrenceStatus }
      : { status: { in: ACTIVE_STATUSES } }
  const occurrences = await prisma.reminderOccurrence.findMany({
    where: {
      ...statusWhere,
      OR: [
        { userId },
        { reminder: { shares: { some: { recipientId: userId } } } },
      ],
    },
    include: {
      reminder: true,
      recipientAlerts: { where: { recipientId: userId } },
    },
    orderBy: { scheduledFor: scope === 'upcoming' ? 'asc' : 'desc' },
    take: scope === 'upcoming' ? 100 : 200,
  })
  return {
    occurrences: occurrences.map((row) =>
      toOccurrence(occurrenceForActor(row, userId, row.recipientAlerts[0])),
    ),
    nextCursor: null,
  }
}

/**
 * History filtered by a free-text search, paged like History. An empty search
 * matches nothing. The term is never logged: it can be as personal as a
 * medication name.
 */
export async function searchHistory(
  userId: string,
  q: string,
  cursor?: string,
): Promise<OccurrencePage> {
  const terms = searchTerms(q)
  if (terms.length === 0) return { occurrences: [], nextCursor: null }
  const matchingIds = await matchingReminderIds(userId, terms)
  return historyPage(userId, cursor, matchingIds)
}

/**
 * One page of History for this person, newest first, optionally limited to the
 * given reminders (a search). Owned firings and firings of reminders shared with
 * them, each with their own alert state.
 */
async function historyPage(
  userId: string,
  cursor: string | undefined,
  reminderIds: string[] | null,
): Promise<{ occurrences: Occurrence[]; nextCursor: string | null }> {
  const rows = await prisma.reminderOccurrence.findMany({
    where: {
      OR: [
        { userId },
        { reminder: { shares: { some: { recipientId: userId } } } },
      ],
      status: { in: HISTORY_STATUSES },
      ...(reminderIds ? { reminderId: { in: reminderIds } } : {}),
    },
    include: {
      reminder: true,
      recipientAlerts: { where: { recipientId: userId } },
    },
    // A *total* ordering, deliberately. One reminder can't have two firings at
    // the same instant (@@unique([reminderId, scheduledFor])), but *different*
    // reminders routinely share one — every reminder set to 09:00 fires
    // together — and history spans all of them. A cursor into a partially
    // ordered set silently skips or repeats the rows sharing the boundary
    // value, so the id tiebreak is what makes each page exact.
    orderBy: [{ scheduledFor: 'desc' }, { id: 'desc' }],
    // One extra row answers "is there another page?" without a second count
    // query; it is sliced off before serializing.
    take: HISTORY_PAGE_SIZE + 1,
    // `skip: 1` steps past the cursor row itself — the client already has it.
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  })

  const hasMore = rows.length > HISTORY_PAGE_SIZE
  const page = hasMore ? rows.slice(0, HISTORY_PAGE_SIZE) : rows
  return {
    occurrences: page.map((row) =>
      toOccurrence(occurrenceForActor(row, userId, row.recipientAlerts[0])),
    ),
    nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null,
  }
}

/**
 * Ids of the reminders this person can see (owned or shared with them) that
 * match every search term. Matching runs here rather than in SQL so History
 * finds exactly what the web's in-memory search finds (`reminderMatchesSearch`).
 */
async function matchingReminderIds(
  userId: string,
  terms: readonly string[],
): Promise<string[]> {
  const reminders = await prisma.reminder.findMany({
    where: {
      OR: [{ userId }, { shares: { some: { recipientId: userId } } }],
    },
    select: {
      id: true,
      title: true,
      details: true,
      type: true,
      typeData: true,
    },
  })
  return reminders
    .filter((reminder) =>
      reminderMatchesSearch(
        { ...reminder, typeData: reminder.typeData as TypeData },
        terms,
      ),
    )
    .map((reminder) => reminder.id)
}
