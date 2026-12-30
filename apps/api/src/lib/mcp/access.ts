/**
 * How each reminder relates to the user a connected AI assistant acts for
 * (docs/agent-access-architecture.md).
 *
 * An assistant may do what the user may do in the app: change, tick, snooze and
 * complete every reminder they own or were given access to, and delete the ones
 * they own. The shared reminder operations enforce that. This module looks the
 * relationship up so that results can say who else a change reaches and which
 * time zone a schedule runs in, and so that refusals explain themselves.
 *
 * The one exception is medication-policy.ts: every `require...` lookup here also
 * refuses a reminder that policy hides from the calling assistant.
 */
import type { ReminderType } from '@persistent/shared'
import { prisma } from '../prisma.js'
import { HttpError, notFound } from '../http-error.js'
import type { AgentPrincipal } from '../oauth/tokens.js'
import { assertVisibleTo } from './medication-policy.js'
import { validTimeZone } from './time.js'

/** How a reminder relates to the user. */
export type AgentRelation =
  'owned' | 'shared_by_you' | 'shared_with_you' | 'assigned_to_you'

/** What an assistant needs to know about one reminder before acting on it. */
export interface AgentAccess {
  relation: AgentRelation
  type: ReminderType
  /** Only the owner may delete, as in the app. Everything else is allowed. */
  canDelete: boolean
  /**
   * The zone the schedule's clock times and dates are in: the owner's, which for
   * a reminder shared with the user may differ from the user's own.
   */
  scheduleTimeZone: string
}

/** Assignment states that still tie the reminder to its creator. */
const LIVE_ASSIGNMENT_STATES: readonly string[] = [
  'PENDING',
  'ACTIVE',
  'REQUESTED',
]

/** The user's access to each of these reminders (unreadable ones are absent). */
export async function agentAccessFor(
  userId: string,
  reminderIds: readonly string[],
): Promise<Map<string, AgentAccess>> {
  if (reminderIds.length === 0) return new Map()

  const rows = await prisma.reminder.findMany({
    where: {
      id: { in: [...reminderIds] },
      OR: [{ userId }, { shares: { some: { recipientId: userId } } }],
    },
    select: {
      id: true,
      userId: true,
      type: true,
      user: { select: { timeZone: true } },
      assignment: { select: { state: true } },
      _count: {
        select: { shares: true, invitations: true, shareRequests: true },
      },
    },
  })

  return new Map(
    rows.map((row) => {
      const access: AgentAccess = {
        relation: relationTo(userId, row),
        type: row.type,
        canDelete: row.userId === userId,
        scheduleTimeZone: validTimeZone(row.user.timeZone),
      }
      return [row.id, access]
    }),
  )
}

/**
 * Name the relationship. Someone only invited or asked so far counts as shared,
 * because they will see the reminder as it is when they accept.
 */
function relationTo(
  userId: string,
  row: {
    userId: string
    assignment: { state: string } | null
    _count: { shares: number; invitations: number; shareRequests: number }
  },
): AgentRelation {
  if (row.userId !== userId) return 'shared_with_you'
  if (row.assignment && LIVE_ASSIGNMENT_STATES.includes(row.assignment.state)) {
    return 'assigned_to_you'
  }

  const others =
    row._count.shares + row._count.invitations + row._count.shareRequests
  return others > 0 ? 'shared_by_you' : 'owned'
}

/**
 * The user's access to one reminder, for this assistant.
 *
 * @throws 404 when the user can neither own nor see it, 403 when it is hidden
 * from this assistant.
 */
export async function requireReminderAccess(
  principal: AgentPrincipal,
  reminderId: string,
): Promise<AgentAccess> {
  const access = (await agentAccessFor(principal.userId, [reminderId])).get(
    reminderId,
  )
  if (!access) throw notFound('Reminder not found.')
  assertVisibleTo(principal, access.type)
  return access
}

/**
 * The user's access to the reminder a firing belongs to.
 *
 * @throws 404 when the user cannot see the firing, 403 when its reminder is
 * hidden from this assistant.
 */
export async function requireFiringAccess(
  principal: AgentPrincipal,
  occurrenceId: string,
): Promise<AgentAccess> {
  const { userId } = principal
  const occurrence = await prisma.reminderOccurrence.findFirst({
    where: {
      id: occurrenceId,
      OR: [
        { userId },
        { reminder: { shares: { some: { recipientId: userId } } } },
      ],
    },
    select: { reminderId: true },
  })
  if (!occurrence) throw notFound('Firing not found.')
  return requireReminderAccess(principal, occurrence.reminderId)
}

/**
 * Refuse a delete the shared operation would answer with a bare "not found",
 * so the assistant can say what the user can do instead.
 *
 * @throws 404 when the user cannot see it, 403 when someone else owns it or it
 * is hidden from this assistant.
 */
export async function requireDeletable(
  principal: AgentPrincipal,
  reminderId: string,
): Promise<void> {
  const access = await requireReminderAccess(principal, reminderId)
  if (!access.canDelete) {
    throw new HttpError(
      403,
      'This reminder was shared with the user by its owner, and only the owner can delete it. The user can open Persistent to leave it instead.',
    )
  }
}
