/**
 * Creating a reminder, shared by the app's reminder route and the integration
 * API so both resolve sharing, mint the first firing and notify clients the same
 * way. On create we immediately materialize near-future occurrences so the next
 * firing doesn't wait for the 5-minute materialization cycle, and fire any that
 * are already due (e.g. a one-shot left at its "now" default) so it nags right
 * away rather than waiting for the tick.
 */
import type { ReminderInputParsed, ShareInput } from '@persistent/shared'
import type { Reminder } from '../generated/prisma/client.js'
import { prisma } from './prisma.js'
import { toReminderData } from './reminder-data.js'
import { badRequest } from './http-error.js'
import {
  materializeReminder,
  fireDueForReminder,
  ensureUnscheduledFiring,
} from './scheduler.js'
import { broadcast } from './realtime.js'
import { nudgeNativeSync } from './delivery/index.js'
import { describeError, logger } from './logger.js'
import { broadcastSharedChange } from './share-access.js'
import { sendShareInvitation } from './share-invitations.js'
import { notifyRequest } from './share-requests.js'

/**
 * Create a reminder owned by `userId`.
 *
 * @param shares Addresses to share with: existing accounts get a share request,
 *   unknown addresses an emailed invitation. Pass `[]` for an unshared reminder.
 * @returns The stored reminder and the invitation addresses whose email failed
 *   (the reminder is still created; the caller reports them).
 * @throws 400 when an address is the owner's own.
 */
export async function createReminder(
  userId: string,
  input: ReminderInputParsed,
  shares: ShareInput[],
): Promise<{ reminder: Reminder; failedInvitations: string[] }> {
  // Resolve grants before writing. Unknown addresses become pending invitations,
  // which only grant access after that address is verified at sign-in. Existing
  // accounts are asked first: a share request grants nothing until accepted.
  const owner = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { email: true, displayName: true },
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
      userId,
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
  return { reminder, failedInvitations }
}

/** Expand a reminder's near-future firings in its owner's time zone. */
export async function materializeForUser(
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
