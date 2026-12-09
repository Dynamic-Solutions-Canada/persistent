/**
 * Reminder definition writes shared by the REST routes and the agent (MCP) tools:
 * create, full update, note ticks and delete. Callers parse and validate input with
 * the shared schemas first; these functions own access checks, version locks,
 * occurrence materialization and every broadcast, so the two entry points cannot
 * drift. Errors are `HttpError`s the caller reports as it sees fit.
 */
import type { z } from 'zod'
import {
  initialSharesSchema,
  checkItemInputSchema,
  reminderInputSchema,
  reminderUpdateInputSchema,
  scheduleTransition,
  todoItems,
  type Reminder as ReminderDto,
  type TypeData,
} from '@persistent/shared'
import { prisma } from '../prisma.js'
import { toReminderData } from '../reminder-data.js'
import { badRequest, conflict, notFound } from '../http-error.js'
import { toReminder } from '../serializers.js'
import { isStaleWrite } from '../conflict.js'
import {
  materializeReminder,
  fireDueForReminder,
  ensureUnscheduledFiring,
} from '../scheduler.js'
import { broadcast } from '../realtime.js'
import { dispatchToUser, nudgeNativeSync } from '../delivery/index.js'
import { describeError, logger } from '../logger.js'
import { lockSharingReminder, withSharingReminder } from '../sharing-access.js'
import {
  editableReminder,
  broadcastSharedChange,
  participantIds,
  toReminderForActor,
} from '../share-access.js'
import { notifyRequest } from '../share-requests.js'
import { sendShareInvitation } from '../share-invitations.js'

/** A reminder definition after `reminderInputSchema` parsing. */
export type ParsedReminderInput = z.output<typeof reminderInputSchema>
/** A full-definition update after `reminderUpdateInputSchema` parsing. */
export type ParsedReminderUpdate = z.output<typeof reminderUpdateInputSchema>
/** Initial share addresses after `initialSharesSchema` parsing. */
export type ParsedInitialShares = z.output<typeof initialSharesSchema>
/** One checklist tick after `checkItemInputSchema` parsing. */
export type ParsedCheckItem = z.output<typeof checkItemInputSchema>

/**
 * The user's own reminders, newest first, each with the state of its latest due
 * firing and how many people it is shared with or offered to.
 */
export async function listOwnedReminders(
  userId: string,
): Promise<{ reminders: ReminderDto[] }> {
  const reminders = await prisma.reminder.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    // Latest occurrence at/before now, so the list can show its state (done,
    // snoozed, escalated, missed, due). Future PENDING ones are ignored here.
    include: {
      _count: {
        select: { shares: true, invitations: true, shareRequests: true },
      },
      occurrences: {
        where: { scheduledFor: { lte: new Date() } },
        orderBy: { scheduledFor: 'desc' },
        take: 1,
      },
    },
  })
  return {
    reminders: reminders.map((r) =>
      toReminder(r, r.occurrences[0] ?? null, {
        shareCount: r._count.shares,
        // Everyone asked but not yet a member: email invitations and requests
        // awaiting an answer both read as "invited" on the card.
        invitationCount: r._count.invitations + r._count.shareRequests,
      }),
    ),
  }
}

/**
 * Create a reminder owned by `userId`, offer it to `shares`, materialize its
 * first firings and fire it at once when already due.
 *
 * @param options.createdByAgent The connected assistant's name when an AI agent
 *   created it through the MCP endpoint, shown as attribution in the app.
 * @returns The new reminder and any invitation addresses whose email failed.
 */
export async function createReminder(
  userId: string,
  input: ParsedReminderInput,
  shares: ParsedInitialShares,
  options: { createdByAgent?: string } = {},
) {
  // Resolve grants before writing. Unknown addresses become pending invitations,
  // which only grant access after that address is verified at sign-in. Existing
  // accounts are asked first: a share request grants nothing until accepted.
  const owner = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { email: true, displayName: true, confirmDoneDefault: true },
  })
  const recipients = new Map<
    string,
    { recipientId: string; invitedById: string; permission: 'EDIT' }
  >()
  const invitations = new Map<
    string,
    { email: string; invitedById: string; permission: 'EDIT' }
  >()
  for (const share of shares) {
    const recipient = await prisma.user.findFirst({
      where: { email: { equals: share.email, mode: 'insensitive' } },
      select: { id: true },
    })
    if (share.email === owner.email.toLowerCase())
      throw badRequest('You already own this reminder.')
    if (!recipient) {
      invitations.set(share.email, {
        email: share.email,
        invitedById: userId,
        permission: 'EDIT',
      })
      continue
    }
    if (recipient.id === userId)
      throw badRequest('You already own this reminder.')
    recipients.set(recipient.id, {
      recipientId: recipient.id,
      invitedById: userId,
      permission: 'EDIT',
    })
  }

  const reminder = await prisma.reminder.create({
    data: {
      ...toReminderData(input),
      // A creator who states no choice (an assistant, a client that predates the
      // toggle) gets the account default rather than the column's.
      confirmDone: input.confirmDone ?? owner.confirmDoneDefault,
      userId,
      createdByAgent: options.createdByAgent ?? null,
      shareRequests: { create: [...recipients.values()] },
      invitations: { create: [...invitations.values()] },
    },
  })

  for (const share of shares) {
    await prisma.shareRecipient.upsert({
      where: { ownerId_email: { ownerId: userId, email: share.email } },
      create: { ownerId: userId, email: share.email },
      update: { lastSharedAt: new Date() },
    })
  }
  const failedInvitations: string[] = []
  for (const invitation of invitations.values()) {
    try {
      await sendShareInvitation({
        ownerId: userId,
        email: invitation.email,
        ownerName: owner.displayName || owner.email,
      })
    } catch (error) {
      failedInvitations.push(invitation.email)
      logger.warn('share invitation email failed', {
        error: describeError(error),
        reminderId: reminder.id,
      })
    }
  }

  for (const recipient of recipients.values()) {
    await notifyRequest({
      kind: 'share',
      senderId: userId,
      recipientId: recipient.recipientId,
      fromName: owner.displayName || owner.email,
      reminderTitle: reminder.title,
      note: input.schedule.kind === 'never',
    })
  }

  // An unscheduled reminder's one firing is minted here rather than by
  // materialization (see `ensureUnscheduledFiring`), anchored to the instant the
  // user created it.
  if (input.schedule.kind === 'none')
    await ensureUnscheduledFiring(reminder, reminder.createdAt)
  await materializeForUser(reminder.id, userId)
  // Fire right away if the first instant is already due (e.g. a one-shot left at
  // its "now" default), so the reminder nags immediately instead of after a tick.
  await fireDueForReminder(reminder.id)
  broadcast(userId, { type: 'reminder.changed', reminderId: reminder.id })
  await broadcastSharedChange(reminder.id, userId)
  void nudgeNativeSync(userId).catch((error) =>
    logger.warn('sync nudge failed', { error: describeError(error) }),
  )
  return { reminder: toReminder(reminder), failedInvitations }
}

/**
 * Replace a reminder's definition for its owner or a share member. Refuses a
 * stale `expectedUpdatedAt` (or legacy `clientEditedAt`) with 409, then rebuilds
 * pending firings and applies the schedule transition.
 */
export async function updateReminder(
  userId: string,
  id: string,
  input: ParsedReminderUpdate,
) {
  const existing = await editableReminder(id, userId)
  if (!existing) throw notFound('Reminder not found.')
  const ownerId = existing.userId

  const { clientEditedAt, expectedUpdatedAt } = input
  const personalShade = input.shadeProminence ?? 'INHERIT'
  const result = await prisma.$transaction(async (transaction) => {
    // Follow membership's parent-before-grant lock order to avoid deadlocks.
    await lockSharingReminder(transaction, existing.id, userId)
    const current = await transaction.reminder.findFirstOrThrow({
      where: { id: existing.id, userId: ownerId },
    })
    const share =
      userId === ownerId
        ? null
        : await transaction.reminderShare.findUnique({
            where: {
              reminderId_recipientId: {
                reminderId: current.id,
                recipientId: userId,
              },
            },
          })
    if (userId !== ownerId && !share) throw notFound('Reminder not found.')

    // Compare the version read when editing began, after acquiring the row lock.
    // Legacy queued writes still use their original client timestamp.
    if (
      expectedUpdatedAt !== undefined
        ? new Date(expectedUpdatedAt).getTime() !== current.updatedAt.getTime()
        : isStaleWrite(clientEditedAt, current.updatedAt)
    ) {
      logger.warn('reminder edit conflict', {
        userId,
        reminderId: current.id,
        operation: 'definition',
      })
      throw conflict(
        'This reminder changed while you were editing. Load the latest version before saving again.',
      )
    }
    if (share) {
      await transaction.reminderShare.update({
        where: {
          reminderId_recipientId: {
            reminderId: current.id,
            recipientId: userId,
          },
        },
        data: {
          shadeProminence: personalShade,
          // Left alone when the request states no choice (an older client).
          confirmDone: input.confirmDone,
        },
      })
    }
    const definitionData = toReminderData(input)
    const reminder = await transaction.reminder.update({
      where: { id: current.id, userId: ownerId },
      data: {
        ...definitionData,
        // A strictly newer token also distinguishes writes within one millisecond.
        updatedAt: new Date(
          Math.max(Date.now(), current.updatedAt.getTime() + 1),
        ),
        // A recipient's personal settings never overwrite the owner's.
        shadeProminence:
          userId === ownerId ? definitionData.shadeProminence : undefined,
        confirmDone:
          userId === ownerId ? definitionData.confirmDone : undefined,
      },
    })
    return {
      reminder,
      previous: current,
      // What this recipient's grant now holds, for the response below.
      personalConfirmDone: input.confirmDone ?? share?.confirmDone ?? true,
    }
  })
  const { reminder } = result

  // Drop not-yet-fired occurrences so the new schedule re-materializes cleanly.
  await prisma.reminderOccurrence.deleteMany({
    where: { reminderId: reminder.id, userId: ownerId, status: 'PENDING' },
  })
  // Only moving between a real schedule, no schedule and a note touches an
  // existing firing; see `scheduleTransition` for why each direction does what
  // it does.
  const beforeKind =
    (result.previous.schedule as unknown as { kind?: string }).kind ?? ''
  const transition = scheduleTransition(beforeKind, input.schedule.kind)
  if (transition === 'retire') {
    const retired = await prisma.reminderOccurrence.findMany({
      where: {
        reminderId: reminder.id,
        userId: ownerId,
        status: { in: ['FIRED', 'ESCALATED', 'SNOOZED'] },
      },
      select: { id: true },
    })
    if (retired.length > 0) {
      await prisma.reminderOccurrence.deleteMany({
        where: { userId: ownerId, id: { in: retired.map((o) => o.id) } },
      })
      logger.info('retired live firings on schedule change', {
        reminderId: reminder.id,
        count: retired.length,
        // Which of the two retiring edits this was: gaining a real schedule, or
        // becoming a note. Both drop firings, for different reasons.
        from: beforeKind,
        to: input.schedule.kind,
      })
      // Clear the live notification/alarm on every device, same as a delete does.
      const participants = await participantIds(reminder.id, ownerId)
      for (const occurrence of retired) {
        for (const participantId of participants) {
          broadcast(participantId, {
            type: 'dismiss',
            occurrenceId: occurrence.id,
          })
          await dispatchToUser(participantId, {
            type: 'dismiss',
            occurrenceId: occurrence.id,
          }).catch((error) =>
            logger.warn('retire dismiss dispatch failed', {
              error: describeError(error),
              occurrenceId: occurrence.id,
            }),
          )
        }
      }
    }
  }
  // Anchored to the edit, not to `createdAt`: this firing exists because the user
  // just took the schedule off, so dating it back to when the reminder was made
  // would put it before the reminder's own start date.
  if (transition === 'mint')
    await ensureUnscheduledFiring(reminder, reminder.updatedAt)
  await materializeForUser(reminder.id, ownerId)
  await fireDueForReminder(reminder.id)
  broadcast(ownerId, { type: 'reminder.changed', reminderId: reminder.id })
  await broadcastSharedChange(reminder.id, ownerId)
  void nudgeNativeSync(ownerId).catch((error) =>
    logger.warn('sync nudge failed', { error: describeError(error) }),
  )
  return {
    reminder: toReminder(
      userId === ownerId
        ? reminder
        : {
            ...reminder,
            shadeProminence: personalShade,
            confirmDone: result.personalConfirmDone,
          },
    ),
  }
}

/** Tick or untick one checklist item on a note (a reminder with no schedule). */
export async function checkNoteItem(
  userId: string,
  id: string,
  input: ParsedCheckItem,
) {
  const updated = await withSharingReminder(
    id,
    userId,
    async (transaction, existing) => {
      if (existing.type !== 'TODO')
        throw badRequest('This reminder has no checklist.')
      const kind = (existing.schedule as unknown as { kind?: string }).kind
      if (kind !== 'never')
        throw badRequest(
          'Only a note is ticked off directly; a scheduled reminder is ticked per firing.',
        )

      const items = todoItems((existing.typeData ?? {}) as TypeData)
      if (!items.some((item) => item.id === input.itemId))
        throw notFound('Checklist item not found.')

      // One atomic statement, for the same reason as the occurrence route: working
      // down a list means several taps in quick succession, each its own request, and
      // a read-modify-write loses every tick but the last. `-` then `||` also makes
      // re-ticking idempotent, so an offline replay can't duplicate an id.
      const { itemId, checked } = input
      await transaction.$executeRaw`
      UPDATE "Reminder"
      SET "checkedItems" = CASE
        WHEN ${checked}::boolean THEN ("checkedItems" - ${itemId}::text) || jsonb_build_array(${itemId}::text)
        ELSE "checkedItems" - ${itemId}::text
      END
      WHERE "id" = ${existing.id} AND "userId" = ${existing.userId}
    `
      return transaction.reminder.findFirstOrThrow({
        where: { id: existing.id, userId: existing.userId },
      })
    },
  )

  // WS only. A note notifies nobody, so there is no notification to re-render and
  // nothing for a device to re-sync — this just lets the user's other open clients
  // converge on the same list.
  broadcast(updated.userId, {
    type: 'reminder.changed',
    reminderId: updated.id,
  })
  await broadcastSharedChange(updated.id, updated.userId)
  return { reminder: await toReminderForActor(updated, userId) }
}

/**
 * Delete a reminder the user owns (or declines an active assignment of it), with
 * every firing, and clear any live notification on every member's devices.
 */
export async function deleteReminder(
  userId: string,
  id: string,
): Promise<void> {
  const existing = await prisma.reminder.findFirst({
    where: { id: id, userId },
  })
  if (!existing) throw notFound('Reminder not found.')

  // Collect occurrences that may have a live notification/alarm so we can clear
  // them everywhere after the cascade delete.
  const active = await prisma.reminderOccurrence.findMany({
    where: {
      reminderId: existing.id,
      userId,
      status: { in: ['FIRED', 'ESCALATED', 'SNOOZED'] },
    },
    select: { id: true },
  })
  const recipients = await prisma.reminderShare.findMany({
    where: { reminderId: existing.id, reminder: { userId } },
    select: { recipientId: true },
  })
  const memberIds = [
    userId,
    ...recipients.map((recipient) => recipient.recipientId),
  ]
  // People asked but not yet answered: their request card goes with the
  // reminder, so their open clients must drop it rather than offer an Accept
  // that can only fail.
  const requested = await prisma.shareRequest.findMany({
    where: { reminderId: existing.id },
    select: { recipientId: true },
  })

  const assignment = await prisma.reminderAssignment.findFirst({
    where: { reminderId: existing.id, recipientId: userId, state: 'ACTIVE' },
    select: { creatorId: true },
  })
  await prisma.$transaction([
    prisma.reminderAssignment.updateMany({
      where: { reminderId: existing.id, recipientId: userId, state: 'ACTIVE' },
      data: { state: 'DECLINED', declinedAt: new Date() },
    }),
    prisma.reminder.delete({ where: { id: existing.id } }),
  ])
  broadcast(userId, { type: 'reminder.changed', reminderId: existing.id })
  for (const { recipientId } of requested)
    broadcast(recipientId, { type: 'request.changed' })
  if (assignment)
    broadcast(assignment.creatorId, { type: 'assignment.changed' })
  for (const recipient of recipients)
    broadcast(recipient.recipientId, { type: 'share.changed' })

  // Dismiss any active notification/alarm for the deleted reminder on every device.
  for (const occurrence of active) {
    for (const memberId of memberIds) {
      broadcast(memberId, { type: 'dismiss', occurrenceId: occurrence.id })
      await dispatchToUser(memberId, {
        type: 'dismiss',
        occurrenceId: occurrence.id,
      }).catch((error) =>
        logger.warn('delete dismiss dispatch failed', {
          error: describeError(error),
          occurrenceId: occurrence.id,
        }),
      )
    }
  }
  // Nudge native devices to drop the deleted reminder's future on-device alarms.
  for (const memberId of memberIds) {
    void nudgeNativeSync(memberId).catch((error) =>
      logger.warn('sync nudge failed', { error: describeError(error) }),
    )
  }
}

/** Materialize near-future firings in the owner's time zone. */
async function materializeForUser(
  reminderId: string,
  userId: string,
): Promise<void> {
  const reminder = await prisma.reminder.findUnique({
    where: { id: reminderId },
  })
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { timeZone: true },
  })
  if (reminder && user) await materializeReminder(reminder, user.timeZone)
}
