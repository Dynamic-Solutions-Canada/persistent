/**
 * Assignment activation: creating the assignee's reminder from a stored draft,
 * either when an invited address signs up (PENDING) or when an existing account
 * accepts a request (REQUESTED, lib/share-requests.ts).
 */
import { assignmentCreateSchema } from '@persistent/shared'
import { Prisma } from '../generated/prisma/client.js'
import { prisma } from './prisma.js'
import { toReminderData } from './reminder-data.js'
import {
  ensureUnscheduledFiring,
  fireDueForReminder,
  materializeReminder,
} from './scheduler.js'
import { broadcast } from './realtime.js'
import { nudgeNativeSync } from './delivery/index.js'
import { describeError, logger } from './logger.js'

/** Create the assignee's first firing and refresh their signed-in clients. */
export async function activateAssignment(
  reminderId: string,
  recipientId: string,
): Promise<void> {
  const reminder = await prisma.reminder.findFirst({
    where: { id: reminderId, userId: recipientId },
  })
  const recipient = await prisma.user.findUnique({
    where: { id: recipientId },
    select: { timeZone: true },
  })
  if (!reminder || !recipient) return

  if ((reminder.schedule as { kind?: string }).kind === 'none') {
    await ensureUnscheduledFiring(reminder, reminder.createdAt)
  }
  await materializeReminder(reminder, recipient.timeZone)
  await fireDueForReminder(reminder.id)
  broadcast(recipientId, { type: 'reminder.changed', reminderId })
  void nudgeNativeSync(recipientId).catch((error) =>
    logger.warn('assignment native sync failed', {
      error: describeError(error),
      reminderId,
    }),
  )
}

/** Claim only a verified email's pending drafts; the reminder belongs to that account. */
export async function claimPendingAssignments(user: {
  id: string
  email: string
}): Promise<void> {
  const pending = await prisma.reminderAssignment.findMany({
    where: {
      recipientEmail: { equals: user.email, mode: 'insensitive' },
      state: 'PENDING',
    },
  })

  for (const assignment of pending) {
    // PENDING only: a REQUESTED assignment waits for its account to answer and
    // is never accepted by signing in (see lib/share-requests.ts).
    const result = await activateAssignmentDraft(assignment, user.id, 'PENDING')
    if (!result) continue

    await activateAssignment(result, user.id)
    broadcast(assignment.creatorId, { type: 'assignment.changed' })
  }
}

/**
 * Create the assignee's reminder from a validated assignment draft and mark the
 * assignment ACTIVE. `fromState` is the only state the claim may move from, so a
 * concurrent decline or a second accept cannot create a second reminder.
 *
 * @returns The new reminder's id, or null when the assignment was no longer in
 *   `fromState` (already answered) or its draft is invalid.
 */
export async function activateAssignmentDraft(
  assignment: { id: string; recipientEmail: string; draft: Prisma.JsonValue },
  recipientId: string,
  fromState: 'PENDING' | 'REQUESTED',
): Promise<string | null> {
  const parsed = assignmentCreateSchema.safeParse({
    recipientEmail: assignment.recipientEmail,
    reminder: assignment.draft,
  })
  if (!parsed.success) {
    logger.error('invalid assignment draft', { assignmentId: assignment.id })
    return null
  }

  return prisma.$transaction(async (transaction) => {
    const claimed = await transaction.reminderAssignment.updateMany({
      where: { id: assignment.id, state: fromState },
      data: { state: 'ACTIVE', recipientId, acceptedAt: new Date() },
    })
    if (claimed.count === 0) return null

    // Double-confirm guards the assignee's own taps, so it starts from THEIR
    // account default, never from whatever the creator's editor happened to send.
    const recipient = await transaction.user.findUniqueOrThrow({
      where: { id: recipientId },
      select: { confirmDoneDefault: true },
    })
    const reminder = await transaction.reminder.create({
      data: {
        ...toReminderData(parsed.data.reminder),
        confirmDone: recipient.confirmDoneDefault,
        userId: recipientId,
      },
    })
    await transaction.reminderAssignment.update({
      where: { id: assignment.id },
      data: { reminderId: reminder.id, draft: Prisma.DbNull },
    })
    return reminder.id
  })
}
