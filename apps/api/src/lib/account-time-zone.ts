/**
 * Moving an account to another time zone.
 *
 * Every schedule the account owns is clock time in its zone, so a move keeps
 * each reminder at the same clock time in the new zone ("daily at 9:00" rings at
 * 9:00 there). What has to change is the firings already materialized as
 * instants in the old zone, up to two days ahead, and the alarms devices armed
 * from them.
 *
 * So a move replaces the firings that have not reached anyone yet (PENDING and
 * still in the future) with the same dates and clock times in the new zone.
 * Each date and time fires once, whatever the zone (`ReminderOccurrence.localSlot`):
 * one that already notified in the old zone is not repeated after a move
 * westward, and a finished one-time reminder never fires again. A waiting
 * firing whose clock time has already passed in the new zone (a move eastward)
 * is skipped, as the person chose: it is not fired late. Anything already fired,
 * snoozed or escalated is the user's to finish and stays as it is.
 *
 * Only an explicit choice in Settings > Account moves the zone; signing in never
 * does. `materializeReminder` locks the account's zone while it stores firings,
 * so an expansion that began in the old zone cannot add its firings afterwards.
 */
import type { User } from '../generated/prisma/client.js'
import { prisma } from './prisma.js'
import { materializeReminder } from './scheduler.js'
import { broadcast } from './realtime.js'
import { nudgeNativeSync } from './delivery/index.js'
import { broadcastAssignmentProgress } from './assignment-progress.js'
import { describeError, logger } from './logger.js'

/**
 * Set `userId`'s time zone to `timeZone` (an already validated IANA id) and move
 * the account's not-yet-fired firings onto it. Returns the updated account. A
 * zone equal to the current one changes nothing.
 */
export async function changeAccountTimeZone(
  userId: string,
  timeZone: string,
  now: Date = new Date(),
): Promise<User> {
  const current = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
  })
  if (current.timeZone === timeZone) return current

  // The zone and the removal of the old-zone firings change together, so the
  // scheduler never expands the new zone beside firings left from the old one.
  const [user, removed] = await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { timeZone } }),
    prisma.reminderOccurrence.deleteMany({
      where: { userId, status: 'PENDING', scheduledFor: { gt: now } },
    }),
  ])

  const reminderIds = await rematerializeOwnedReminders(userId, timeZone, now)
  logger.info('account time zone changed', {
    userId,
    reminders: reminderIds.length,
    removedFirings: removed.count,
  })

  await announceMovedSchedules(userId, reminderIds)
  return user
}

/**
 * Expand every active reminder `userId` owns in `timeZone` now, rather than at
 * the next scheduler cycle, without back-filling: a clock time already past in
 * the new zone is skipped. One reminder that fails is logged and left to the next
 * cycle, so the rest still move and every device is still told. Returns the ids
 * of the account's active reminders.
 */
async function rematerializeOwnedReminders(
  userId: string,
  timeZone: string,
  now: Date,
): Promise<string[]> {
  const reminders = await prisma.reminder.findMany({
    where: { userId, active: true },
  })
  for (const reminder of reminders) {
    try {
      await materializeReminder(reminder, timeZone, now, {
        backfillOneShot: false,
      })
    } catch (error) {
      logger.warn('materialize after zone change failed', {
        error: describeError(error),
        reminderId: reminder.id,
      })
    }
  }
  return reminders.map((reminder) => reminder.id)
}

/**
 * Tell every client whose alarms or lists just moved: the account's own (the
 * caller announces the profile itself, `account.changed`), the people its reminders are shared with, whose
 * firings follow the owner's schedule, and the creators following progress on
 * reminders assigned to it. Each person gets one nudge, however many of the
 * account's reminders they share.
 */
async function announceMovedSchedules(
  userId: string,
  reminderIds: readonly string[],
): Promise<void> {
  broadcast(userId, { type: 'reminder.changed', reminderId: null })
  nudge(userId)

  const shares = await prisma.reminderShare.findMany({
    where: { reminderId: { in: [...reminderIds] }, reminder: { userId } },
    select: { recipientId: true },
  })
  for (const recipientId of new Set(shares.map((share) => share.recipientId))) {
    broadcast(recipientId, { type: 'reminder.changed', reminderId: null })
    nudge(recipientId)
  }

  for (const reminderId of reminderIds) {
    await broadcastAssignmentProgress(reminderId)
  }
}

/** Ask one person's native devices to re-arm their alarms; failures are logged. */
function nudge(userId: string): void {
  void nudgeNativeSync(userId).catch((error) =>
    logger.warn('sync nudge failed', { error: describeError(error) }),
  )
}
