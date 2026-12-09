/**
 * Explicit reminder sharing. A share never changes ownership of the reminder or
 * its firings. Owner queries and recipient queries use separate user-scoped keys.
 */
import { Router } from 'express'
import {
  isTimeless,
  shareInputSchema,
  type Schedule,
  type SharedReminder,
} from '@persistent/shared'
import { prisma } from '../lib/prisma.js'
import { requireUser, requireUserId } from '../lib/auth-middleware.js'
import { badRequest, forbidden, notFound } from '../lib/http-error.js'
import { broadcast } from '../lib/realtime.js'
import { sendShareInvitationFor } from '../lib/share-invitations.js'
import { occurrenceForActor } from '../lib/recipient-alert-state.js'
import { nudgeNativeSync } from '../lib/delivery/index.js'
import { describeError, logger } from '../lib/logger.js'
import { toCheckedItemIds, toReminder } from '../lib/serializers.js'
import { expandSchedule, NEXT_FIRE_HORIZON_MS } from '../lib/schedule-expand.js'
import type { Prisma } from '../generated/prisma/client.js'

import {
  withSharingReminder,
  canManageInvitation,
  broadcastSharingChange,
} from '../lib/sharing-access.js'
import { notifyRequest, sharingSeatCount } from '../lib/share-requests.js'

export const sharesRouter = Router()
sharesRouter.use(requireUser)

/** Include the latest due firing so recipients classify one-time reminders like owners do. */
const receivedShareInclude = (now: Date) =>
  ({
    reminder: {
      include: {
        user: { select: { email: true, displayName: true, timeZone: true } },
        occurrences: {
          where: { scheduledFor: { lte: now } },
          orderBy: { scheduledFor: 'desc' },
          take: 1,
        },
      },
    },
  }) satisfies Prisma.ReminderShareInclude

/** Remember an address after a grant or invitation is stored, even if later removed. */
async function rememberRecipient(
  database: Prisma.TransactionClient,
  ownerId: string,
  email: string,
): Promise<void> {
  await database.shareRecipient.upsert({
    where: { ownerId_email: { ownerId, email } },
    create: { ownerId, email },
    update: { lastSharedAt: new Date() },
  })
}

/** Project canonical reminder data with the recipient's personal display preference. */
function toSharedReminder(
  share: Prisma.ReminderShareGetPayload<{
    include: ReturnType<typeof receivedShareInclude>
  }>,
  firings: SharedReminder['activeFirings'],
  now: Date,
): SharedReminder {
  const { reminder } = share
  const schedule = reminder.schedule as unknown as Schedule
  const nextScheduledFor =
    reminder.active && !isTimeless(schedule.kind)
      ? (expandSchedule({
          schedule,
          startDate: reminder.startDate,
          endDate: reminder.endDate,
          timeZone: reminder.user.timeZone,
          from: now,
          to: new Date(now.getTime() + NEXT_FIRE_HORIZON_MS),
          maxResults: 1,
        })[0]?.toISOString() ?? null)
      : null
  return {
    id: reminder.id,
    title: reminder.title,
    details: reminder.details,
    type: reminder.type,
    typeData: reminder.typeData as SharedReminder['typeData'],
    checkedItemIds: toCheckedItemIds(reminder.checkedItems),
    isNote: schedule.kind === 'never',
    active: reminder.active,
    ownerName: reminder.user.displayName || reminder.user.email,
    ownerTimeZone: reminder.user.timeZone,
    nextScheduledFor,
    permission: 'EDIT',
    activeFirings: firings,
    editableReminder: {
      ...toReminder(reminder, reminder.occurrences[0] ?? null),
      shadeProminence: share.shadeProminence,
      confirmDone: share.confirmDone,
    },
    updatedAt: reminder.updatedAt.toISOString(),
  }
}

sharesRouter.get('/received', async (request, response) => {
  const recipientId = requireUserId(request)
  const now = new Date()
  const shares = await prisma.reminderShare.findMany({
    where: { recipientId },
    include: receivedShareInclude(now),
    orderBy: { createdAt: 'desc' },
  })
  const firings = await prisma.reminderOccurrence.findMany({
    where: {
      reminderId: { in: shares.map((share) => share.reminderId) },
      reminder: { shares: { some: { recipientId } } },
      status: { in: ['FIRED', 'ESCALATED', 'SNOOZED'] },
    },
    include: { recipientAlerts: { where: { recipientId } } },
  })
  response.json({
    reminders: shares.map((share) =>
      toSharedReminder(
        share,
        firings
          .filter((firing) => firing.reminderId === share.reminderId)
          .map((firing) => {
            const personal = occurrenceForActor(
              firing,
              recipientId,
              firing.recipientAlerts[0],
            )
            return {
              id: personal.id,
              status: personal.status,
              scheduledFor: personal.scheduledFor.toISOString(),
              snoozedUntil: personal.snoozedUntil?.toISOString() ?? null,
              checkedItemIds: toCheckedItemIds(personal.checkedItems),
            }
          }),
        now,
      ),
    ),
  })
})

sharesRouter.get('/recipients', async (request, response) => {
  const ownerId = requireUserId(request)
  const recipients = await prisma.shareRecipient.findMany({
    where: { ownerId },
    orderBy: { lastSharedAt: 'desc' },
    take: 20,
    select: { email: true },
  })
  response.json({ recipients: recipients.map((recipient) => recipient.email) })
})

/** Leaving removes only the caller's grant; the owner's reminder and firings survive. */
sharesRouter.delete('/received/:reminderId', async (request, response) => {
  const recipientId = requireUserId(request)
  const reminder = await withSharingReminder(
    request.params.reminderId,
    recipientId,
    async (transaction, reminder) => {
      const deleted = await transaction.reminderShare.deleteMany({
        where: { reminderId: reminder.id, recipientId },
      })
      if (deleted.count === 0) throw notFound('Shared reminder not found.')
      await transaction.recipientAlertState.deleteMany({
        where: { recipientId, occurrence: { reminderId: reminder.id } },
      })
      return reminder
    },
  )
  await broadcastSharingChange(reminder.id, reminder.userId, recipientId)
  broadcast(recipientId, { type: 'reminder.changed', reminderId: reminder.id })
  void nudgeNativeSync(recipientId).catch((error) =>
    logger.warn('leave shared reminder sync failed', {
      error: describeError(error),
      reminderId: reminder.id,
    }),
  )
  response.json({ ok: true })
})

sharesRouter.get('/:reminderId', async (request, response) => {
  const userId = requireUserId(request)
  const roster = await withSharingReminder(
    request.params.reminderId,
    userId,
    async (transaction, reminder) => {
      const shares = await transaction.reminderShare.findMany({
        where: {
          reminderId: reminder.id,
          reminder: { userId: reminder.userId },
        },
        include: { recipient: { select: { email: true, displayName: true } } },
        orderBy: { createdAt: 'asc' },
      })
      const invitations = await transaction.reminderInvitation.findMany({
        where: {
          reminderId: reminder.id,
          reminder: { userId: reminder.userId },
        },
        orderBy: { createdAt: 'asc' },
      })
      const requests = await transaction.shareRequest.findMany({
        where: {
          reminderId: reminder.id,
          reminder: { userId: reminder.userId },
        },
        include: { recipient: { select: { email: true, displayName: true } } },
        orderBy: { createdAt: 'asc' },
      })
      return {
        owner: reminder.user,
        shares: [
          ...shares.map((share) => ({
            recipientId: share.recipientId,
            email: share.recipient.email,
            displayName: share.recipient.displayName,
            permission: 'EDIT',
            pending: false,
            canRemove: canManageInvitation(
              reminder.userId,
              share.invitedById,
              userId,
            ),
          })),
          ...requests.map((shareRequest) => ({
            recipientId: shareRequest.recipientId,
            email: shareRequest.recipient.email,
            displayName: shareRequest.recipient.displayName,
            permission: 'EDIT',
            pending: true,
            awaitingResponse: true,
            canRemove: canManageInvitation(
              reminder.userId,
              shareRequest.invitedById,
              userId,
            ),
          })),
          ...invitations.map((invitation) => ({
            recipientId: null,
            email: invitation.email,
            displayName: null,
            permission: 'EDIT',
            pending: true,
            canRemove: canManageInvitation(
              reminder.userId,
              invitation.invitedById,
              userId,
            ),
          })),
        ],
      }
    },
  )
  response.json(roster)
})

sharesRouter.put('/:reminderId', async (request, response) => {
  const userId = requireUserId(request)
  const parsed = shareInputSchema.safeParse(request.body)
  if (!parsed.success) throw badRequest('Enter a valid email and access level.')

  const result = await withSharingReminder(
    request.params.reminderId,
    userId,
    async (transaction, reminder) => {
      if (
        await transaction.reminderAssignment.findUnique({
          where: { reminderId: reminder.id },
        })
      ) {
        throw badRequest('Assigned reminders can have only one recipient.')
      }

      // Google may have stored the account's original email casing; addresses are
      // matched case-insensitively just like the sign-in field presented to people.
      const recipient = await transaction.user.findFirst({
        where: { email: { equals: parsed.data.email, mode: 'insensitive' } },
      })
      if (parsed.data.email === reminder.user.email.toLowerCase()) {
        throw badRequest('The owner already has access.')
      }
      if (recipient?.id === userId) throw badRequest('You already have access.')

      if (!recipient) {
        const existing = await transaction.reminderInvitation.findUnique({
          where: {
            reminderId_email: {
              reminderId: reminder.id,
              email: parsed.data.email,
            },
          },
        })
        if (
          existing &&
          !canManageInvitation(reminder.userId, existing.invitedById, userId)
        ) {
          throw forbidden(
            'Only the owner or inviter can resend this invitation.',
          )
        }
        if (!existing) {
          const count = await sharingSeatCount(transaction, reminder.id)
          if (count >= 20)
            throw badRequest('You can share with up to 20 people.')
        }
        await transaction.reminderInvitation.upsert({
          where: {
            reminderId_email: {
              reminderId: reminder.id,
              email: parsed.data.email,
            },
          },
          create: {
            reminderId: reminder.id,
            email: parsed.data.email,
            invitedById: userId,
            permission: 'EDIT',
          },
          update: { permission: 'EDIT' },
        })
        await rememberRecipient(transaction, userId, parsed.data.email)
        return {
          reminder,
          requested: false,
          share: {
            recipientId: null,
            email: parsed.data.email,
            displayName: null,
            permission: 'EDIT' as const,
            pending: true,
          },
        }
      }

      const current = await transaction.reminderShare.findUnique({
        where: {
          reminderId_recipientId: {
            reminderId: reminder.id,
            recipientId: recipient.id,
          },
        },
      })
      if (current) {
        // Already a member: sharing again changes nothing.
        await rememberRecipient(transaction, userId, parsed.data.email)
        return {
          reminder,
          requested: false,
          share: {
            recipientId: recipient.id,
            email: recipient.email,
            displayName: recipient.displayName,
            permission: 'EDIT' as const,
            pending: false,
          },
        }
      }

      // An account may have registered while its email invitation is still being
      // claimed. That person signed up from the invitation, which counts as
      // accepting it, so it becomes a share as the claim would have made it,
      // keeping the invitation's author.
      const pendingInvitation = await transaction.reminderInvitation.findUnique(
        {
          where: {
            reminderId_email: {
              reminderId: reminder.id,
              email: parsed.data.email,
            },
          },
        },
      )
      if (pendingInvitation) {
        await transaction.reminderShare.create({
          data: {
            reminderId: reminder.id,
            recipientId: recipient.id,
            invitedById: pendingInvitation.invitedById,
            permission: 'EDIT',
          },
        })
        await transaction.reminderInvitation.deleteMany({
          where: { reminderId: reminder.id, email: parsed.data.email },
        })
        await rememberRecipient(transaction, userId, parsed.data.email)
        return {
          reminder,
          requested: false,
          share: {
            recipientId: recipient.id,
            email: recipient.email,
            displayName: recipient.displayName,
            permission: 'EDIT' as const,
            pending: false,
          },
        }
      }

      // Everyone else is asked first (#35): a request grants nothing until the
      // recipient accepts it. Asking again keeps the first sender as its author.
      const existingRequest = await transaction.shareRequest.findUnique({
        where: {
          reminderId_recipientId: {
            reminderId: reminder.id,
            recipientId: recipient.id,
          },
        },
      })
      if (!existingRequest) {
        const count = await sharingSeatCount(transaction, reminder.id)
        if (count >= 20) throw badRequest('You can share with up to 20 people.')
        await transaction.shareRequest.create({
          data: {
            reminderId: reminder.id,
            recipientId: recipient.id,
            invitedById: userId,
            permission: 'EDIT',
          },
        })
      }
      await rememberRecipient(transaction, userId, parsed.data.email)
      return {
        reminder,
        requested: !existingRequest,
        share: {
          recipientId: recipient.id,
          email: recipient.email,
          displayName: recipient.displayName,
          permission: 'EDIT' as const,
          pending: true,
          awaitingResponse: true,
        },
      }
    },
  )

  // Persist and invalidate before delivery: a mail failure leaves a retryable invitation.
  await broadcastSharingChange(result.reminder.id, result.reminder.userId)
  if (result.share.pending && result.share.recipientId) {
    // A request: only the recipient's request list changes. A repeated share
    // re-sends nothing, so it cannot be used to nag someone.
    if (result.requested) {
      const sender = await prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { email: true, displayName: true },
      })
      await notifyRequest({
        kind: 'share',
        senderId: userId,
        recipientId: result.share.recipientId,
        fromName: sender.displayName || sender.email,
        reminderTitle: result.reminder.title,
        note:
          (result.reminder.schedule as { kind?: string } | null)?.kind ===
          'never',
      })
    }
  } else if (result.share.recipientId) {
    broadcast(result.share.recipientId, {
      type: 'reminder.changed',
      reminderId: result.reminder.id,
    })
    void nudgeNativeSync(result.share.recipientId).catch((error) =>
      logger.warn('new share sync failed', {
        error: describeError(error),
        reminderId: result.reminder.id,
      }),
    )
  } else {
    await deliverInvitation(userId, result.reminder.id, result.share.email)
  }
  response.json({ share: result.share })
})

sharesRouter.delete(
  '/:reminderId/invitations/:email',
  async (request, response) => {
    const userId = requireUserId(request)
    const reminder = await withSharingReminder(
      request.params.reminderId,
      userId,
      async (transaction, reminder) => {
        const deleted = await transaction.reminderInvitation.deleteMany({
          where: {
            reminderId: reminder.id,
            email: request.params.email.toLowerCase(),
            reminder: { userId: reminder.userId },
            ...(reminder.userId === userId ? {} : { invitedById: userId }),
          },
        })
        if (deleted.count === 0) throw notFound('Invitation not found.')
        return reminder
      },
    )
    await broadcastSharingChange(reminder.id, reminder.userId)
    response.json({ ok: true })
  },
)

sharesRouter.post(
  '/:reminderId/invitations/:email/resend',
  async (request, response) => {
    const userId = requireUserId(request)
    const invitation = await withSharingReminder(
      request.params.reminderId,
      userId,
      async (transaction, reminder) => {
        const invitation = await transaction.reminderInvitation.findFirst({
          where: {
            reminderId: reminder.id,
            email: request.params.email.toLowerCase(),
            reminder: { userId: reminder.userId },
            ...(reminder.userId === userId ? {} : { invitedById: userId }),
          },
        })
        if (!invitation) throw notFound('Invitation not found.')
        return invitation
      },
    )
    await deliverInvitation(userId, invitation.reminderId, invitation.email)
    response.json({ ok: true })
  },
)

sharesRouter.delete('/:reminderId/:recipientId', async (request, response) => {
  const userId = requireUserId(request)
  const reminder = await withSharingReminder(
    request.params.reminderId,
    userId,
    async (transaction, reminder) => {
      const scope = {
        reminderId: reminder.id,
        recipientId: request.params.recipientId,
        reminder: { userId: reminder.userId },
        ...(reminder.userId === userId ? {} : { invitedById: userId }),
      }
      const deleted = await transaction.reminderShare.deleteMany({
        where: scope,
      })
      // Removing someone who has not answered yet withdraws their request.
      const withdrawn = await transaction.shareRequest.deleteMany({
        where: scope,
      })
      if (deleted.count === 0 && withdrawn.count === 0)
        throw notFound('Share not found.')
      await transaction.recipientAlertState.deleteMany({
        where: {
          recipientId: request.params.recipientId,
          occurrence: { reminderId: reminder.id },
        },
      })
      return reminder
    },
  )
  await broadcastSharingChange(
    reminder.id,
    reminder.userId,
    request.params.recipientId,
  )
  broadcast(request.params.recipientId, {
    type: 'reminder.changed',
    reminderId: reminder.id,
  })
  broadcast(request.params.recipientId, { type: 'request.changed' })
  void nudgeNativeSync(request.params.recipientId).catch((error) =>
    logger.warn('removed share sync failed', {
      error: describeError(error),
      reminderId: reminder.id,
    }),
  )
  response.json({ ok: true })
})

/** Log retryable email failures without recipient addresses or message contents. */
async function deliverInvitation(
  actorId: string,
  reminderId: string,
  email: string,
): Promise<void> {
  try {
    await sendShareInvitationFor(actorId, email)
  } catch (error) {
    logger.warn('share invitation delivery failed', {
      actorId,
      reminderId,
      error: describeError(error),
    })
    throw error
  }
}
