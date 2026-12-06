/**
 * The Done and snooze actions on one firing, shared by the app's occurrence
 * routes and the integration API so both keep exactly the same guarantees
 * (docs/notification-behavior.md): a Done or snooze clears the notification on
 * every device, and a late or repeated request never resurrects a finished firing.
 *
 * Both act as `userId`, who must be the firing's owner or a share recipient; a
 * recipient's snooze is personal (RecipientAlertState) and leaves the owner's
 * firing alone.
 */
import { MAX_SNOOZE_MINUTES, type Occurrence } from '@persistent/shared'
import { prisma } from './prisma.js'
import { badRequest, conflict, notFound } from './http-error.js'
import { toOccurrence } from './serializers.js'
import { broadcast } from './realtime.js'
import { dispatchToUser } from './delivery/index.js'
import { ackDecision } from './occurrence-ack.js'
import { logger } from './logger.js'
import {
  actionableOccurrence,
  broadcastSharedChange,
  participantIds,
  personalOccurrence,
} from './share-access.js'
import { occurrenceForActor } from './recipient-alert-state.js'
import { broadcastAssignmentProgress } from './assignment-progress.js'

/** Clear a shown notification on every one of the user's clients and devices. */
export async function dismissEverywhere(
  userId: string,
  occurrenceId: string,
): Promise<void> {
  broadcast(userId, { type: 'dismiss', occurrenceId })
  await dispatchToUser(userId, { type: 'dismiss', occurrenceId })
}

/**
 * Mark a firing done for everyone who shares it.
 *
 * @param client Who asked, for the ack log only (a user agent, or the OAuth client id).
 * @returns The firing as `userId` sees it. Idempotent: a repeat returns the done firing.
 * @throws 404 when `userId` cannot act on the firing, 409 when it cannot be done
 *   (for example a future firing, which an ack would otherwise silently cancel).
 */
export async function acknowledgeOccurrence(
  occurrenceId: string,
  userId: string,
  client: string | undefined,
): Promise<Occurrence> {
  const existing = await actionableOccurrence(occurrenceId, userId)
  if (!existing) throw notFound('Occurrence not found.')
  const personal = await personalOccurrence(existing, userId)

  // An ack confirms a *nagging* occurrence is done; acking one that is not yet
  // due would silently cancel its firing (the tick only fires PENDING). Log every
  // ack with its prior status + client so a premature ack is traceable.
  const now = new Date()
  const decision = ackDecision(personal.status, existing.scheduledFor, now)
  logger.info('occurrence ack', {
    occurrenceId: existing.id,
    reminderId: existing.reminderId,
    priorStatus: personal.status,
    decision,
    userAgent: client,
  })

  if (decision === 'reject') {
    throw conflict(`Cannot acknowledge a ${personal.status} occurrence.`)
  }
  if (decision === 'noop') {
    // Idempotent retry: already acknowledged and already dismissed everywhere.
    return toOccurrence(personal)
  }

  // Another participant may finish between the read and write. Do not let a
  // delayed request overwrite that terminal state or send a second dismissal.
  const claimed = await prisma.reminderOccurrence.updateMany({
    where: {
      id: existing.id,
      status: { in: ['PENDING', 'FIRED', 'ESCALATED', 'SNOOZED'] },
    },
    data: {
      status: 'ACKNOWLEDGED',
      acknowledgedAt: now,
      // A due PENDING ack (native alarm beat the server tick) never got a firedAt;
      // stamp it from scheduledFor so history/escalation anchors stay coherent.
      ...(existing.firedAt ? {} : { firedAt: existing.scheduledFor }),
    },
  })
  const updated = await prisma.reminderOccurrence.findUniqueOrThrow({
    where: { id: existing.id },
    include: { reminder: true },
  })
  if (claimed.count === 0) {
    return toOccurrence(occurrenceForActor(updated, userId, null))
  }

  // Clear it everywhere, then tell the owner's and the participants' clients.
  const members = await participantIds(existing.reminderId, existing.userId)
  for (const memberId of members) await dismissEverywhere(memberId, updated.id)
  broadcast(existing.userId, {
    type: 'occurrence.changed',
    occurrence: toOccurrence(updated),
  })
  await broadcastSharedChange(existing.reminderId, existing.userId)
  return toOccurrence(occurrenceForActor(updated, userId, null))
}

/**
 * Snooze a nagging firing until `snoozedUntil`.
 *
 * @returns The firing as `userId` sees it. A firing that is no longer nagging is
 *   returned unchanged, so a queued snooze replayed after a Done cannot revive it.
 * @throws 404 when `userId` cannot act on the firing, 400 when the instant is not
 *   in the future or is more than `MAX_SNOOZE_MINUTES` away.
 */
export async function snoozeOccurrence(
  occurrenceId: string,
  userId: string,
  snoozedUntil: Date,
): Promise<Occurrence> {
  const existing = await actionableOccurrence(occurrenceId, userId)
  if (!existing) throw notFound('Occurrence not found.')
  const personal = await personalOccurrence(existing, userId)

  // Only a nagging occurrence can be snoozed — a queued device snooze draining
  // after an ack must not resurrect a terminal occurrence (same guard as silence).
  if (
    personal.status !== 'FIRED' &&
    personal.status !== 'ESCALATED' &&
    personal.status !== 'SNOOZED'
  ) {
    return toOccurrence(personal)
  }

  // The picker sends an exact instant. Check its range when the request reaches
  // the server, including when an offline mutation is replayed later.
  const now = Date.now()
  if (
    snoozedUntil.getTime() <= now ||
    snoozedUntil.getTime() - now > MAX_SNOOZE_MINUTES * 60_000
  ) {
    logger.warn('snooze time rejected', { occurrenceId: existing.id, userId })
    throw badRequest('Snooze time must be in the future and within one year.')
  }

  // The owner snoozes the firing itself.
  if (userId === existing.userId) {
    const changed = await prisma.reminderOccurrence.updateMany({
      where: {
        id: existing.id,
        status: { in: ['FIRED', 'ESCALATED', 'SNOOZED'] },
      },
      data: { status: 'SNOOZED', snoozedUntil },
    })
    const updated = await prisma.reminderOccurrence.findUniqueOrThrow({
      where: { id: existing.id },
      include: { reminder: true },
    })
    if (changed.count === 0) return toOccurrence(updated)

    await dismissEverywhere(userId, updated.id)
    broadcast(userId, {
      type: 'occurrence.changed',
      occurrence: toOccurrence(updated),
    })
    await broadcastAssignmentProgress(existing.reminderId)
    return toOccurrence(updated)
  }

  // A share recipient snoozes only their own alert.
  const state = await prisma.recipientAlertState.upsert({
    where: {
      occurrenceId_recipientId: {
        occurrenceId: existing.id,
        recipientId: userId,
      },
    },
    create: { occurrenceId: existing.id, recipientId: userId, snoozedUntil },
    update: { snoozedUntil },
  })
  const updated = occurrenceForActor(existing, userId, state)
  await dismissEverywhere(userId, updated.id)
  broadcast(userId, {
    type: 'occurrence.changed',
    occurrence: toOccurrence(updated),
  })
  broadcast(userId, {
    type: 'reminder.changed',
    reminderId: existing.reminderId,
  })
  await broadcastAssignmentProgress(existing.reminderId)
  return toOccurrence(updated)
}
