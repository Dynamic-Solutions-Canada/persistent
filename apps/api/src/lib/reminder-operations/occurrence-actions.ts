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
import type { Prisma } from '../../generated/prisma/client.js'
import { prisma } from '../prisma.js'
import { badRequest, conflict, notFound } from '../http-error.js'
import { toOccurrence } from '../serializers.js'
import { broadcast } from '../realtime.js'
import { dispatchToUser, nudgeNativeSync } from '../delivery/index.js'
import {
  ackDecision,
  nagActionDecision,
  type NagActionDecision,
} from '../occurrence-action-rules.js'
import { announceFiring } from '../scheduler.js'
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
 * member on their personal alert state. A firing that is not yet due, or is
 * finished, is returned unchanged.
 *
 * A firing that is due but still PENDING is snoozed too: the device rang it
 * before the server tick marked it (`occurrence-action-rules.ts`). The snooze marks it
 * fired at its scheduled time and tells the other participants it came due,
 * because the tick now skips it.
 */
export async function snoozeOccurrence(
  userId: string,
  id: string,
  input: z.output<typeof snoozeInputSchema>,
): Promise<OccurrenceResult> {
  const existing = await actionableOccurrence(id, userId)
  if (!existing) throw notFound('Occurrence not found.')
  const personal = await personalOccurrence(existing, userId)

  // Only a nagging (or due, unmarked) occurrence can be snoozed: a queued device
  // snooze draining after an ack must not resurrect a terminal occurrence (same
  // guard as silence).
  const now = new Date()
  const decision = nagActionDecision(
    personal.status,
    existing.scheduledFor,
    now,
  )
  if (decision === 'noop') {
    return { occurrence: toOccurrence(personal) }
  }
  if (decision === 'fire') {
    // Traceable like ack's prior status: this is the race behind GitHub issue 92.
    logger.info('snooze of a due firing before the tick', {
      occurrenceId: existing.id,
      reminderId: existing.reminderId,
    })
  }

  const snoozedUntil =
    'until' in input
      ? new Date(input.until)
      : new Date(now.getTime() + input.minutes * 60_000)
  // The picker sends an exact instant. Check its range when the request reaches
  // the server, including when an offline mutation is replayed later.
  if (
    snoozedUntil.getTime() <= now.getTime() ||
    snoozedUntil.getTime() - now.getTime() > MAX_SNOOZE_MINUTES * 60_000
  ) {
    logger.warn('snooze time rejected', { occurrenceId: existing.id, userId })
    throw badRequest('Snooze time must be in the future and within one year.')
  }

  const snooze = { decision, snoozedUntil, now }
  if (userId === existing.userId) return snoozeOwnFiring(existing, snooze)
  return snoozeSharedFiring(userId, existing, snooze)
}

type ActionableOccurrence = NonNullable<
  Awaited<ReturnType<typeof actionableOccurrence>>
>

/** A snooze that has passed its checks: what it does and until when. */
type SnoozeChange = {
  decision: Exclude<NagActionDecision, 'noop'>
  snoozedUntil: Date
  now: Date
}

/** The owner's snooze, written on the firing itself. */
async function snoozeOwnFiring(
  existing: ActionableOccurrence,
  { decision, snoozedUntil, now }: SnoozeChange,
): Promise<OccurrenceResult> {
  // A due PENDING firing goes straight to SNOOZED in one write. Going through
  // FIRED first would leave a moment where a sync sees a past-due firing and
  // rings it again on the device that just snoozed it.
  let tookFromPending = false
  if (decision === 'fire') {
    tookFromPending = await claimDueFiring(existing, now, {
      status: 'SNOOZED',
      snoozedUntil,
    })
  }

  // Otherwise it is nagging, or the tick fired it meanwhile: snooze as usual.
  let changed = tookFromPending
  if (!tookFromPending) {
    const result = await prisma.reminderOccurrence.updateMany({
      where: {
        id: existing.id,
        status: { in: ['FIRED', 'ESCALATED', 'SNOOZED'] },
      },
      data: { status: 'SNOOZED', snoozedUntil },
    })
    changed = result.count > 0
  }

  const updated = await prisma.reminderOccurrence.findUniqueOrThrow({
    where: { id: existing.id },
    include: { reminder: true },
  })
  if (!changed) {
    return { occurrence: toOccurrence(updated) }
  }

  await dismissEverywhere(existing.userId, updated.id)
  broadcast(existing.userId, {
    type: 'occurrence.changed',
    occurrence: toOccurrence(updated),
  })
  await broadcastAssignmentProgress(existing.reminderId)
  if (tookFromPending) {
    await announceFiring(updated.id, { except: existing.userId })
  }
  return { occurrence: toOccurrence(updated) }
}

/** A share member's snooze, written on their personal alert state. */
async function snoozeSharedFiring(
  userId: string,
  existing: ActionableOccurrence,
  { decision, snoozedUntil, now }: SnoozeChange,
): Promise<OccurrenceResult> {
  // A member cannot snooze the shared firing itself, so a due PENDING one is
  // marked FIRED for everyone first, as the tick would. The member's own snooze
  // then holds it back for them alone.
  let tookFromPending = false
  if (decision === 'fire') {
    tookFromPending = await claimDueFiring(existing, now, { status: 'FIRED' })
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

  // Read the firing again once it has left PENDING: a member's view of a PENDING
  // firing stays PENDING whatever their own snooze says.
  const current =
    decision === 'fire'
      ? await prisma.reminderOccurrence.findUniqueOrThrow({
          where: { id: existing.id },
          include: { reminder: true },
        })
      : existing
  const updated = occurrenceForActor(current, userId, state)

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
  if (tookFromPending) {
    await announceFiring(existing.id, { except: userId })
  }
  return { occurrence: toOccurrence(updated) }
}

/**
 * Take a due firing out of PENDING before the tick does. Its fire is stamped at
 * the scheduled time, when the device rang it, as Done does, so escalation and
 * ordering count from there.
 *
 * @param change the status it moves to, and the snooze end when that is SNOOZED.
 * @param database the client to write with: a transaction's, when the caller holds one.
 * @returns false when the tick or another action changed it first.
 */
async function claimDueFiring(
  occurrence: { id: string; userId: string; scheduledFor: Date },
  now: Date,
  change: { status: 'FIRED' } | { status: 'SNOOZED'; snoozedUntil: Date },
  database: Prisma.TransactionClient = prisma,
): Promise<boolean> {
  const claimed = await database.reminderOccurrence.updateMany({
    where: {
      id: occurrence.id,
      // The owner's row, scoped like every domain write; access was checked first.
      userId: occurrence.userId,
      status: 'PENDING',
      scheduledFor: { lte: now },
    },
    data: {
      ...change,
      firedAt: occurrence.scheduledFor,
      lastNotifiedAt: occurrence.scheduledFor,
    },
  })
  return claimed.count > 0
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
      // snooze: a toggle queued on a device and drained after the ack must not
      // rewrite a finished firing's record of what was actually done. A due
      // firing the tick has not marked yet is nagging on the device, so it is
      // marked fired here, under the reminder lock, and the tick then skips it.
      const now = new Date()
      const decision = nagActionDecision(
        current.status,
        current.scheduledFor,
        now,
      )
      if (decision === 'noop') {
        return { updated: current, changed: false, tookFromPending: false }
      }
      let tookFromPending = false
      if (decision === 'fire') {
        tookFromPending = await claimDueFiring(
          current,
          now,
          { status: 'FIRED' },
          transaction,
        )
      }

      // Applied as ONE atomic statement rather than the obvious read-modify-write,
      // which loses a tick whenever two arrive together, and they do: working down a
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

      return { updated, changed: changed > 0, tookFromPending }
    },
  )
  const { updated } = result
  if (result.tookFromPending) {
    // The tick will skip it now, so announce it as the tick would. Unlike a
    // snooze, no dismiss follows, so nobody is left out: a device of the person
    // ticking that already shows it ignores the fire push, and one that missed
    // the ring gets it.
    await announceFiring(updated.id)
  }
  if (!result.changed) {
    return {
      occurrence: toOccurrence(await personalOccurrence(updated, userId)),
    }
  }

  // A notification lists only the items still unticked, so this tick changed its
  // text. Web clients converge over WS; native devices need the FCM-only `sync` to
  // re-pull and re-post the nag (silently: `ensureNags` re-posts on text drift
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
  // The person ticking gets their own snooze and escalation back, not the owner's.
  // Looked up last, so a failure here cannot keep the saved tick from everyone.
  return { occurrence: toOccurrence(await personalOccurrence(updated, userId)) }
}

/** Clear one firing's notification on every device of `userId`. */
async function dismissEverywhere(
  userId: string,
  occurrenceId: string,
): Promise<void> {
  broadcast(userId, { type: 'dismiss', occurrenceId })
  await dispatchToUser(userId, { type: 'dismiss', occurrenceId })
}
