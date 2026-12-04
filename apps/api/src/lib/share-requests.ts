/**
 * Requests: shares and assignments offered to an existing account, which must
 * accept before anything is granted (GitHub issue #35).
 *
 * A share request is its own `ShareRequest` row, never a `ReminderShare`, so the
 * many queries that decide what a recipient can read, act on, or be alerted about
 * cannot include a pending recipient by mistake. An assignment request is a
 * `ReminderAssignment` in state REQUESTED holding its validated draft; the
 * assignee's reminder is only created on accept. Sign-in claiming
 * (`claimShareInvitations`, `claimPendingAssignments`) never touches either:
 * those convert email invitations for people who signed up from them.
 *
 * Every function here is scoped by the authenticated recipient's id.
 */
import type { IncomingRequest, RequestKind } from '@persistent/shared'
import { Prisma } from '../generated/prisma/client.js'
import { prisma } from './prisma.js'
import { notFound } from './http-error.js'
import { broadcast } from './realtime.js'
import { dispatchToUser, nudgeNativeSync } from './delivery/index.js'
import { rateLimit } from './rate-limit.js'
import { describeError, logger } from './logger.js'
import { activateAssignment, activateAssignmentDraft } from './assignments.js'
import { broadcastSharingChange } from './sharing-access.js'

const DAY_MS = 24 * 60 * 60_000

/**
 * People holding or offered access to a reminder: members, email invitations and
 * open requests. The cap of 20 counts all three, so requests cannot be used to
 * get around it.
 */
export async function sharingSeatCount(
  database: Prisma.TransactionClient,
  reminderId: string,
): Promise<number> {
  // One after another: inside a transaction these share one connection.
  const shares = await database.reminderShare.count({ where: { reminderId } })
  const invitations = await database.reminderInvitation.count({
    where: { reminderId },
  })
  const requests = await database.shareRequest.count({ where: { reminderId } })
  return shares + invitations + requests
}

/**
 * Tell a recipient a request arrived: refresh their open clients, and push a
 * notification to their phones.
 *
 * The push is rate limited per sender and per recipient so repeated sharing cannot
 * be used to spam someone's phone; the request itself is still stored and shows
 * in the app. Delivery failures are logged, never thrown: the request is saved.
 */
export async function notifyRequest(input: {
  kind: RequestKind
  senderId: string
  recipientId: string
  fromName: string
  reminderTitle: string
  /** The shared item is a note (share requests only). */
  note?: boolean
}): Promise<void> {
  broadcast(input.recipientId, { type: 'request.changed' })
  const allowed =
    rateLimit(`request-push:${input.recipientId}`, 20, DAY_MS) &&
    rateLimit(`request-push:${input.senderId}:${input.recipientId}`, 5, DAY_MS)
  if (!allowed) return
  try {
    await dispatchToUser(input.recipientId, {
      type: 'request',
      requestKind: input.kind,
      fromName: input.fromName,
      reminderTitle: input.reminderTitle,
      requestNote: input.note ?? false,
    })
  } catch (error) {
    logger.warn('request push failed', {
      error: describeError(error),
      recipientId: input.recipientId,
    })
  }
}

/** The pending requests addressed to this account, newest first. */
export async function listIncomingRequests(
  recipientId: string,
): Promise<IncomingRequest[]> {
  const shareRequests = await prisma.shareRequest.findMany({
    where: { recipientId },
    include: {
      reminder: {
        select: {
          title: true,
          type: true,
          schedule: true,
          user: { select: { email: true, displayName: true } },
        },
      },
      invitedBy: { select: { email: true, displayName: true } },
    },
  })
  const assignmentRequests = await prisma.reminderAssignment.findMany({
    where: { recipientId, state: 'REQUESTED' },
    include: { creator: { select: { email: true, displayName: true } } },
  })

  const requests: IncomingRequest[] = [
    ...shareRequests.map((request) => {
      // The inviter may be a member other than the owner; fall back to the
      // owner when that account has since been deleted.
      const from = request.invitedBy ?? request.reminder.user
      return {
        kind: 'share' as const,
        id: request.reminderId,
        title: request.reminder.title,
        type: request.reminder.type,
        note: (request.reminder.schedule as { kind?: string }).kind === 'never',
        fromName: from.displayName || from.email,
        createdAt: request.createdAt.toISOString(),
      }
    }),
    ...assignmentRequests.map((assignment) => ({
      kind: 'assignment' as const,
      id: assignment.id,
      title: assignment.title,
      type: draftType(assignment.draft),
      note: false,
      fromName: assignment.creator.displayName || assignment.creator.email,
      createdAt: assignment.createdAt.toISOString(),
    })),
  ]
  return requests.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** The reminder type stored in an assignment draft, defaulting to a plain reminder. */
function draftType(draft: Prisma.JsonValue): IncomingRequest['type'] {
  const type = (draft as { type?: unknown } | null)?.type
  return type === 'TODO' || type === 'MEDICATION' ? type : 'NONE'
}

/**
 * Accept a share request: it becomes a normal share, with the same refreshes and
 * native sync a direct share used to send. Throws 404 when there is no request
 * for this account (withdrawn, already answered, or never sent).
 */
export async function acceptShareRequest(
  recipientId: string,
  reminderId: string,
): Promise<void> {
  const ownerId = await prisma.$transaction(async (transaction) => {
    // The same parent lock membership changes take, so a request withdrawn while
    // this waited cannot be accepted.
    const locked = await transaction.$queryRaw<Array<{ userId: string }>>`
      SELECT "userId" FROM "Reminder" WHERE id = ${reminderId} FOR UPDATE
    `
    const owner = locked[0]?.userId
    const request = owner
      ? await transaction.shareRequest.findUnique({
          where: { reminderId_recipientId: { reminderId, recipientId } },
        })
      : null
    if (!owner || !request) throw notFound('Request not found.')

    await transaction.shareRequest.delete({
      where: { reminderId_recipientId: { reminderId, recipientId } },
    })
    await transaction.reminderShare.upsert({
      where: { reminderId_recipientId: { reminderId, recipientId } },
      create: {
        reminderId,
        recipientId,
        invitedById: request.invitedById,
        permission: request.permission,
      },
      update: {},
    })
    return owner
  })

  await broadcastSharingChange(reminderId, ownerId)
  broadcast(recipientId, { type: 'request.changed' })
  broadcast(recipientId, { type: 'reminder.changed', reminderId })
  void nudgeNativeSync(recipientId).catch((error) =>
    logger.warn('accepted share sync failed', {
      error: describeError(error),
      reminderId,
    }),
  )
}

/** Decline a share request. Members' rosters refresh so the sharer sees it gone. */
export async function declineShareRequest(
  recipientId: string,
  reminderId: string,
): Promise<void> {
  const request = await prisma.shareRequest.findUnique({
    where: { reminderId_recipientId: { reminderId, recipientId } },
    include: { reminder: { select: { userId: true } } },
  })
  if (!request) throw notFound('Request not found.')
  await prisma.shareRequest.deleteMany({ where: { reminderId, recipientId } })
  await broadcastSharingChange(reminderId, request.reminder.userId)
  broadcast(recipientId, { type: 'request.changed' })
}

/** Accept an assignment request: the assignee's reminder is created and starts. */
export async function acceptAssignmentRequest(
  recipientId: string,
  assignmentId: string,
): Promise<void> {
  const assignment = await prisma.reminderAssignment.findFirst({
    where: { id: assignmentId, recipientId, state: 'REQUESTED' },
  })
  if (!assignment) throw notFound('Request not found.')
  const reminderId = await activateAssignmentDraft(
    assignment,
    recipientId,
    'REQUESTED',
  )
  if (!reminderId) throw notFound('Request not found.')
  await activateAssignment(reminderId, recipientId)
  broadcast(assignment.creatorId, { type: 'assignment.changed' })
  broadcast(recipientId, { type: 'request.changed' })
}

/** Decline an assignment request: no reminder is ever created for the recipient. */
export async function declineAssignmentRequest(
  recipientId: string,
  assignmentId: string,
): Promise<void> {
  const assignment = await prisma.reminderAssignment.findFirst({
    where: { id: assignmentId, recipientId, state: 'REQUESTED' },
    select: { creatorId: true },
  })
  if (!assignment) throw notFound('Request not found.')
  const declined = await prisma.reminderAssignment.updateMany({
    where: { id: assignmentId, recipientId, state: 'REQUESTED' },
    data: { state: 'DECLINED', declinedAt: new Date(), draft: Prisma.DbNull },
  })
  if (declined.count === 0) throw notFound('Request not found.')
  broadcast(assignment.creatorId, { type: 'assignment.changed' })
  broadcast(recipientId, { type: 'request.changed' })
}
