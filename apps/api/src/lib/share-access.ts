/** Access checks for shared reminder actions; an explicit grant permits collaboration. */
import { prisma } from './prisma.js'
import { broadcast } from './realtime.js'
import type {
  Reminder as ReminderRow,
  ReminderOccurrence,
} from '../generated/prisma/client.js'
import type { Reminder } from '@persistent/shared'
import { reminderForActor } from './personal-notification-settings.js'
import { toReminder } from './serializers.js'
import { occurrenceForActor } from './recipient-alert-state.js'
import { nudgeNativeSync } from './delivery/index.js'
import { describeError, logger } from './logger.js'
import { broadcastAssignmentProgress } from './assignment-progress.js'

/** Find a firing the actor owns or may act on through a reminder share. */
export async function actionableOccurrence(id: string, actorId: string) {
  return prisma.reminderOccurrence.findFirst({
    where: {
      id,
      OR: [
        { userId: actorId },
        { reminder: { shares: { some: { recipientId: actorId } } } },
      ],
    },
    include: { reminder: true },
  })
}

/** Apply the actor's own snooze and escalation state after access was checked. */
export async function personalOccurrence<T extends ReminderOccurrence>(
  occurrence: T,
  actorId: string,
): Promise<T> {
  if (occurrence.userId === actorId) return occurrence
  const state = await prisma.recipientAlertState.findUnique({
    where: {
      occurrenceId_recipientId: {
        occurrenceId: occurrence.id,
        recipientId: actorId,
      },
    },
  })
  return occurrenceForActor(occurrence, actorId, state)
}

/**
 * Serialize a reminder for the person who asked for it, after access was checked.
 *
 * The owner gets the row as stored. A share member gets the same definition with
 * their OWN personal settings (shade prominence and the Done confirmation, held
 * on their grant) in place of the owner's, so no response hands one participant
 * another's choice. A member whose grant is gone by now gets the defaults a new
 * grant starts with, never the owner's values.
 *
 * @param lastOccurrence The latest due firing, when the response shows its state.
 */
export async function toReminderForActor(
  reminder: ReminderRow,
  actorId: string,
  lastOccurrence: ReminderOccurrence | null = null,
): Promise<Reminder> {
  if (reminder.userId === actorId) return toReminder(reminder, lastOccurrence)

  const share = await prisma.reminderShare.findUnique({
    where: {
      reminderId_recipientId: { reminderId: reminder.id, recipientId: actorId },
    },
    select: { shadeProminence: true, confirmDone: true },
  })
  return toReminder(reminderForActor(reminder, actorId, share), lastOccurrence)
}

/** Owner and current recipients who must receive a shared Done or definition change. */
export async function participantIds(
  reminderId: string,
  ownerId: string,
): Promise<string[]> {
  const shares = await prisma.reminderShare.findMany({
    where: { reminderId, reminder: { userId: ownerId } },
    select: { recipientId: true },
  })
  return [ownerId, ...shares.map((share) => share.recipientId)]
}

/** Find a reminder the actor owns or has explicit edit permission for. */
export async function editableReminder(id: string, actorId: string) {
  return prisma.reminder.findFirst({
    where: {
      id,
      OR: [{ userId: actorId }, { shares: { some: { recipientId: actorId } } }],
    },
  })
}

/** Find a reminder that the actor may complete or change checklist progress on. */
export async function actionableReminder(id: string, actorId: string) {
  return prisma.reminder.findFirst({
    where: {
      id,
      OR: [{ userId: actorId }, { shares: { some: { recipientId: actorId } } }],
    },
  })
}

/** Refresh recipient web views and native alarms after a shared definition or firing changes. */
export async function broadcastSharedChange(
  reminderId: string,
  ownerId: string,
) {
  await broadcastAssignmentProgress(reminderId)
  const shares = await prisma.reminderShare.findMany({
    where: { reminderId, reminder: { userId: ownerId } },
    select: { recipientId: true },
  })
  for (const share of shares) {
    broadcast(share.recipientId, { type: 'reminder.changed', reminderId })
    void nudgeNativeSync(share.recipientId).catch((error) =>
      logger.warn('shared reminder sync nudge failed', {
        error: describeError(error),
        reminderId,
      }),
    )
  }
}
