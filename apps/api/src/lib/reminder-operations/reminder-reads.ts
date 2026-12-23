/**
 * Reminder reads beyond the owner's own list: one reminder the user can see
 * (owned or shared with them), the reminders shared with them, and a
 * reminder's own upcoming and nagging firings. Every query is scoped to what
 * the user owns or has been granted, as everywhere else.
 */
import type { Occurrence, Reminder } from '@persistent/shared'
import { prisma } from '../prisma.js'
import { toOccurrence, toReminder } from '../serializers.js'
import { occurrenceForActor } from '../recipient-alert-state.js'
import { toReminderForActor } from '../share-access.js'

/** Where clause: reminders this user owns or has been granted. */
function readableBy(userId: string) {
  return {
    OR: [{ userId }, { shares: { some: { recipientId: userId } } }],
  }
}

/** The latest due firing, for a reminder's list state. */
const latestDueFiring = () => ({
  where: { scheduledFor: { lte: new Date() } },
  orderBy: { scheduledFor: 'desc' as const },
  take: 1,
})

/**
 * One reminder the user owns or was granted, or null. It carries this person's
 * own personal settings, because an assistant's edit writes back what it read.
 */
export async function findReadableReminder(
  userId: string,
  id: string,
): Promise<Reminder | null> {
  const row = await prisma.reminder.findFirst({
    where: { id, ...readableBy(userId) },
    include: { occurrences: latestDueFiring() },
  })
  return row
    ? toReminderForActor(row, userId, row.occurrences[0] ?? null)
    : null
}

/** Reminders other people have shared with this user, newest share first. */
export async function listRemindersSharedWithUser(
  userId: string,
): Promise<Reminder[]> {
  const rows = await prisma.reminder.findMany({
    where: { shares: { some: { recipientId: userId } } },
    include: { occurrences: latestDueFiring() },
    orderBy: { createdAt: 'desc' },
  })
  return rows.map((row) => toReminder(row, row.occurrences[0] ?? null))
}

/**
 * One reminder's next not-yet-due firings (soonest first) and the ones nagging
 * now, each with this user's personal alert state.
 */
export async function reminderFirings(
  userId: string,
  reminderId: string,
  upcomingLimit = 5,
): Promise<{ upcoming: Occurrence[]; nagging: Occurrence[] }> {
  const include = {
    reminder: true,
    recipientAlerts: { where: { recipientId: userId } },
  } as const
  const where = {
    reminderId,
    OR: [
      { userId },
      { reminder: { shares: { some: { recipientId: userId } } } },
    ],
  }
  const [upcoming, nagging] = await Promise.all([
    prisma.reminderOccurrence.findMany({
      where: { ...where, status: 'PENDING' },
      include,
      orderBy: { scheduledFor: 'asc' },
      take: upcomingLimit,
    }),
    prisma.reminderOccurrence.findMany({
      where: { ...where, status: { in: ['FIRED', 'ESCALATED', 'SNOOZED'] } },
      include,
      orderBy: { scheduledFor: 'desc' },
    }),
  ])
  const toPersonal = (row: (typeof upcoming)[number]) =>
    toOccurrence(occurrenceForActor(row, userId, row.recipientAlerts[0]))
  return {
    upcoming: upcoming.map(toPersonal),
    nagging: nagging.map(toPersonal),
  }
}

/** One firing the user can see, with their personal alert state, or null. */
export async function findReadableOccurrence(
  userId: string,
  id: string,
): Promise<Occurrence | null> {
  const row = await prisma.reminderOccurrence.findFirst({
    where: {
      id,
      OR: [
        { userId },
        { reminder: { shares: { some: { recipientId: userId } } } },
      ],
    },
    include: {
      reminder: true,
      recipientAlerts: { where: { recipientId: userId } },
    },
  })
  return row
    ? toOccurrence(occurrenceForActor(row, userId, row.recipientAlerts[0]))
    : null
}
