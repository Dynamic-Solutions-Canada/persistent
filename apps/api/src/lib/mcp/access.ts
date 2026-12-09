/**
 * What a connected AI assistant may see and change (docs/agent-access-architecture.md).
 *
 * An assistant reads everything the user can read: their own reminders,
 * reminders shared with them, and reminders assigned to them. It may change only
 * reminders that involve nobody else: owned by the user, not shared, not offered
 * to anyone (pending invitations and share requests count), and not an
 * assignment. Every write tool calls `requireAgentWritable` first, because the
 * shared reminder operations deliberately admit share members.
 */
import { prisma } from '../prisma.js'
import { HttpError, notFound } from '../http-error.js'

/** How a reminder relates to the user, as the assistant sees it. */
export type AgentAccess =
  'owned' | 'shared_by_you' | 'shared_with_you' | 'assigned_to_you'

/** Assignment states that still tie the reminder to its creator. */
const LIVE_ASSIGNMENT_STATES = ['PENDING', 'ACTIVE', 'REQUESTED'] as const

/** Thrown when the assistant may read a reminder but not change it. */
export class AgentReadOnlyError extends HttpError {
  constructor(access: AgentAccess) {
    super(
      403,
      access === 'shared_with_you'
        ? 'This reminder was shared with the user by someone else. Assistants cannot change shared reminders; ask the user to open Persistent to change it.'
        : access === 'shared_by_you'
          ? 'The user shares this reminder with other people (or has offered to). Assistants cannot change shared reminders; ask the user to open Persistent to change it.'
          : 'This reminder was assigned to the user by someone who follows its progress. Assistants cannot change assigned reminders; ask the user to open Persistent to change it.',
    )
  }
}

/** The relationship of each of these reminders to the user (unreadable ones are absent). */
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
      assignment: { select: { state: true } },
      _count: {
        select: { shares: true, invitations: true, shareRequests: true },
      },
    },
  })
  const result = new Map<string, AgentAccess>()
  for (const row of rows) {
    if (row.userId !== userId) {
      result.set(row.id, 'shared_with_you')
    } else if (
      row.assignment &&
      (LIVE_ASSIGNMENT_STATES as readonly string[]).includes(
        row.assignment.state,
      )
    ) {
      result.set(row.id, 'assigned_to_you')
    } else if (
      row._count.shares + row._count.invitations + row._count.shareRequests >
      0
    ) {
      result.set(row.id, 'shared_by_you')
    } else {
      result.set(row.id, 'owned')
    }
  }
  return result
}

/**
 * Refuse unless the assistant may change this reminder.
 *
 * @throws 404 when the user cannot see it, 403 when it involves someone else.
 */
export async function requireAgentWritable(
  userId: string,
  reminderId: string,
): Promise<void> {
  const access = (await agentAccessFor(userId, [reminderId])).get(reminderId)
  if (!access) throw notFound('Reminder not found.')
  if (access !== 'owned') throw new AgentReadOnlyError(access)
}

/**
 * Refuse unless the assistant may act on this firing (its reminder is writable).
 *
 * @returns The firing's reminder id.
 */
export async function requireAgentWritableOccurrence(
  userId: string,
  occurrenceId: string,
): Promise<string> {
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
  await requireAgentWritable(userId, occurrence.reminderId)
  return occurrence.reminderId
}
