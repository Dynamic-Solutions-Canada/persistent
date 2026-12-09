/**
 * Firing (occurrence) actions shared by the REST routes and the agent (MCP)
 * tools: Done, Undo done, snooze and checklist ticks. Callers parse input with
 * the shared schemas; these functions own access checks, the conditional writes
 * that serialize against concurrent actions, and the dismiss/broadcast fan-out.
 */
import type { z } from 'zod'
import {
  MAX_SNOOZE_MINUTES,
  checkItemInputSchema,
  snoozeInputSchema,
  todoItems,
  undoDoneInputSchema,
  type Occurrence,
  type TypeData,
} from '@persistent/shared'
import { prisma } from '../prisma.js'
import { badRequest, conflict, notFound } from '../http-error.js'
import { toOccurrence } from '../serializers.js'
import { broadcast } from '../realtime.js'
import { dispatchToUser, nudgeNativeSync } from '../delivery/index.js'
import { ackDecision } from '../occurrence-ack.js'
import { describeError, logger } from '../logger.js'
import {
  actionableOccurrence,
  broadcastSharedChange,
  participantIds,
  personalOccurrence,
} from '../share-access.js'
import { withSharingReminder } from '../sharing-access.js'
import { occurrenceForActor } from '../recipient-alert-state.js'
import { broadcastAssignmentProgress } from '../assignment-progress.js'

/**
 * Who is acting: the user, the client's user agent for logs, and the connected
 * assistant's name when an AI agent acts through the MCP endpoint (recorded as
 * attribution on what it completes).
 */
export interface OccurrenceActor {
  userId: string
  userAgent?: string
  agentName?: string
}

type OccurrenceResult = { occurrence: Occurrence }

/**
 * Mark one firing done. Idempotent for an already-done firing; refuses (409) a
 * firing that is not yet due or is terminal, because acking it would silently
 * cancel it. Dismisses the notification on every member's devices.
 */
export async function acknowledgeOccurrence(
  actor: OccurrenceActor,
  id: string,
): Promise<OccurrenceResult> {
  const { userId, userAgent, agentName } = actor
  const existing = await actionableOccurrence(id, userId)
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
    userAgent,
    agent: agentName,
  })

  if (decision === 'reject') {
    throw conflict(`Cannot acknowledge a ${personal.status} occurrence.`)
  }
  if (decision === 'noop') {
    // Idempotent retry: already acknowledged and already dismissed everywhere.
    return { occurrence: toOccurrence(personal) }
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
      acknowledgedByAgent: agentName ?? null,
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
    return {
      occurrence: toOccurrence(occurrenceForActor(updated, userId, null)),
    }
  }

  const members = await participantIds(existing.reminderId, existing.userId)
  for (const memberId of members) await dismissEverywhere(memberId, updated.id)
  broadcast(existing.userId, {
    type: 'occurrence.changed',
    occurrence: toOccurrence(updated),
  })
  await broadcastSharedChange(existing.reminderId, existing.userId)
  return {
    occurrence: toOccurrence(occurrenceForActor(updated, userId, null)),
  }
}

/**
 * Reopen exactly one completion, identified by its `acknowledgedAt`. It never
 * creates a new firing or changes the schedule.
 */
export async function undoOccurrenceDone(
  userId: string,
  id: string,
  input: z.output<typeof undoDoneInputSchema>,
): Promise<OccurrenceResult> {
  const existing = await actionableOccurrence(id, userId)
  if (!existing) throw notFound('Occurrence not found.')
  const now = new Date()
  const updated = await withSharingReminder(
    existing.reminderId,
    userId,
    async (transaction, reminder) => {
      // The conditional write also serializes against Done. A retry after a later
      // completion must never reopen that newer completion.
      const changed = await transaction.reminderOccurrence.updateMany({
        where: {
          id: existing.id,
          userId: reminder.userId,
          reminderId: reminder.id,
          status: 'ACKNOWLEDGED',
          acknowledgedAt: new Date(input.acknowledgedAt),
        },
        data: {
          status: 'FIRED',
          acknowledgedAt: null,
          acknowledgedByAgent: null,
          snoozedUntil: null,
          escalatedAt: null,
          escalationSilencedAt: now,
          lastNotifiedAt: now,
        },
      })
      if (!changed.count)
        throw conflict(
          'This completion has changed. Refresh History before trying again.',
        )
      // Notes cannot have live firings. Changing back to a reminder is a separate edit.
      if ((reminder.schedule as { kind?: string }).kind === 'never') {
        throw conflict(
          'This reminder is now a note. Change its schedule before undoing completion.',
        )
      }
      // A member who never snoozed/escalated may not have a personal state yet.
      // Give every current recipient the same restored, non-escalated starting point.
      const shares = await transaction.reminderShare.findMany({
        where: {
          reminderId: reminder.id,
          reminder: { userId: reminder.userId },
        },
        select: { recipientId: true },
      })
      await transaction.recipientAlertState.createMany({
        data: shares.map(({ recipientId }) => ({
          occurrenceId: existing.id,
          recipientId,
          escalationSilencedAt: now,
          lastNotifiedAt: now,
        })),
        skipDuplicates: true,
      })
      await transaction.recipientAlertState.updateMany({
        where: {
          occurrenceId: existing.id,
          occurrence: { userId: reminder.userId },
        },
        data: {
          snoozedUntil: null,
          escalatedAt: null,
          escalationSilencedAt: now,
          lastNotifiedAt: now,
        },
      })
      return transaction.reminderOccurrence.findFirstOrThrow({
        where: { id: existing.id, userId: reminder.userId },
        include: { reminder: true },
      })
    },
  )
  logger.info('occurrence completion undone', {
    occurrenceId: updated.id,
    reminderId: updated.reminderId,
    actorId: userId,
  })
  broadcast(updated.userId, {
    type: 'occurrence.changed',
    occurrence: toOccurrence(updated),
  })
  await broadcastSharedChange(updated.reminderId, updated.userId)
  void nudgeNativeSync(updated.userId).catch((error) =>
    logger.warn('undo completion sync nudge failed', {
      error: describeError(error),
      occurrenceId: updated.id,
    }),
  )
  return { occurrence: toOccurrence(updated) }
}

/**
 * Snooze one nagging firing, for the owner on the firing itself and for a share
 * member on their personal alert state. A firing that is not nagging is
 * returned unchanged.
 */
export async function snoozeOccurrence(
  userId: string,
  id: string,
  input: z.output<typeof snoozeInputSchema>,
): Promise<OccurrenceResult> {
  const existing = await actionableOccurrence(id, userId)
  if (!existing) throw notFound('Occurrence not found.')
  const personal = await personalOccurrence(existing, userId)

  // Only a nagging occurrence can be snoozed — a queued device snooze draining
  // after an ack must not resurrect a terminal occurrence (same guard as silence).
  if (
    personal.status !== 'FIRED' &&
    personal.status !== 'ESCALATED' &&
    personal.status !== 'SNOOZED'
  ) {
    return { occurrence: toOccurrence(personal) }
  }

  const now = Date.now()
  const snoozedUntil =
    'until' in input
      ? new Date(input.until)
      : new Date(now + input.minutes * 60_000)
  // The picker sends an exact instant. Check its range when the request reaches
  // the server, including when an offline mutation is replayed later.
  if (
    snoozedUntil.getTime() <= now ||
    snoozedUntil.getTime() - now > MAX_SNOOZE_MINUTES * 60_000
  ) {
    logger.warn('snooze time rejected', { occurrenceId: existing.id, userId })
    throw badRequest('Snooze time must be in the future and within one year.')
  }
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
    if (changed.count === 0) {
      return { occurrence: toOccurrence(updated) }
    }
    await dismissEverywhere(userId, updated.id)
    broadcast(userId, {
      type: 'occurrence.changed',
      occurrence: toOccurrence(updated),
    })
    await broadcastAssignmentProgress(existing.reminderId)
    return { occurrence: toOccurrence(updated) }
  }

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
  return { occurrence: toOccurrence(updated) }
}

/**
 * Tick or untick one checklist item on one nagging firing. Ticking the last item
 * deliberately does not complete the firing: only Done does.
 */
export async function checkOccurrenceItem(
  userId: string,
  id: string,
  input: z.output<typeof checkItemInputSchema>,
): Promise<OccurrenceResult> {
  const existing = await actionableOccurrence(id, userId)
  if (!existing) throw notFound('Occurrence not found.')
  const result = await withSharingReminder(
    existing.reminderId,
    userId,
    async (transaction, reminder) => {
      const current = await transaction.reminderOccurrence.findFirst({
        where: {
          id: existing.id,
          userId: reminder.userId,
          reminderId: reminder.id,
        },
        include: { reminder: true },
      })
      if (!current) throw notFound('Occurrence not found.')
      if (current.reminder.type !== 'TODO')
        throw badRequest('This reminder has no checklist.')

      const items = todoItems((current.reminder.typeData ?? {}) as TypeData)
      if (!items.some((item) => item.id === input.itemId))
        throw notFound('Checklist item not found.')

      // Only a nagging firing has a checklist to work through. Same guard as
      // silence/snooze: a toggle queued on a device and drained after the ack must not
      // rewrite a finished firing's record of what was actually done.
      if (
        current.status !== 'FIRED' &&
        current.status !== 'ESCALATED' &&
        current.status !== 'SNOOZED'
      ) {
        return { updated: current, changed: false }
      }

      // Applied as ONE atomic statement rather than the obvious read-modify-write,
      // which loses a tick whenever two arrive together — and they do: working down a
      // checklist means tapping several items in quick succession, and each tap is its
      // own request. Read-modify-write has both read `[]` before either write lands, so
      // the second overwrites the first.
      //
      // `-` removes every matching element (so re-ticking can't duplicate, making the
      // toggle idempotent for offline replays) and `||` appends. The tagged template
      // parameterizes this atomic write; ownership and live status remain predicates
      // even after authorization was rechecked under the reminder lock.
      const { itemId, checked } = input
      const changed = await transaction.$executeRaw`
      UPDATE "ReminderOccurrence"
      SET "checkedItems" = CASE
        WHEN ${checked}::boolean THEN ("checkedItems" - ${itemId}::text) || jsonb_build_array(${itemId}::text)
        ELSE "checkedItems" - ${itemId}::text
      END
      WHERE "id" = ${current.id} AND "userId" = ${current.userId}
        AND "status" IN ('FIRED', 'ESCALATED', 'SNOOZED')
    `
      const updated = await transaction.reminderOccurrence.findFirstOrThrow({
        where: { id: current.id, userId: current.userId },
        include: { reminder: true },
      })

      return { updated, changed: changed > 0 }
    },
  )
  const { updated } = result
  if (!result.changed) {
    return { occurrence: toOccurrence(updated) }
  }

  // A notification lists only the items still unticked, so this tick changed its
  // text. Web clients converge over WS; native devices need the FCM-only `sync` to
  // re-pull and re-post the nag (silently — `ensureNags` re-posts on text drift
  // with `alertOnce`, so refreshing the list never re-alerts).
  // Not awaited: working down a checklist is a burst of taps, and none of them
  // should wait on an FCM round trip to answer.
  broadcast(existing.userId, {
    type: 'occurrence.changed',
    occurrence: toOccurrence(updated),
  })
  await broadcastSharedChange(existing.reminderId, existing.userId)
  void nudgeNativeSync(existing.userId).catch((error) =>
    logger.warn('checklist sync nudge failed', {
      error: describeError(error),
      occurrenceId: updated.id,
    }),
  )
  return { occurrence: toOccurrence(updated) }
}

/** Clear one firing's notification on every device of `userId`. */
async function dismissEverywhere(
  userId: string,
  occurrenceId: string,
): Promise<void> {
  broadcast(userId, { type: 'dismiss', occurrenceId })
  await dispatchToUser(userId, { type: 'dismiss', occurrenceId })
}
