/**
 * Occurrence routes: the "due now / needs confirmation" feed plus the explicit
 * completion (ack), explicit undo, snooze, silence, and checklist-item actions.
 *
 * Acknowledging or snoozing broadcasts a `dismiss` (over WS and push) so the
 * notification clears on every one of the user's devices — the cross-device
 * dismiss sync that backs the "device-scheduled + server backup" model.
 * Silencing an escalation instead broadcasts a `silence`: it stops the alarm but
 * keeps the occurrence FIRED/nagging, and suppresses any further escalation.
 */
import { Router } from 'express'
import type { ReminderOccurrence } from '../generated/prisma/client.js'
import {
  checkItemInputSchema,
  undoDoneInputSchema,
  snoozeInputSchema,
  historySearchSchema,
} from '@persistent/shared'
import { prisma } from '../lib/prisma.js'
import { requireUser, requireUserId } from '../lib/auth-middleware.js'
import { badRequest, notFound } from '../lib/http-error.js'
import { toOccurrence, toCheckedItemIds } from '../lib/serializers.js'
import { broadcast } from '../lib/realtime.js'
import { dispatchToUser } from '../lib/delivery/index.js'
import {
  notificationTitle,
  notificationBody,
} from '../lib/notification-format.js'
import {
  actionableOccurrence,
  personalOccurrence,
} from '../lib/share-access.js'
import { occurrenceForActor } from '../lib/recipient-alert-state.js'
import { broadcastAssignmentProgress } from '../lib/assignment-progress.js'
import {
  acknowledgeOccurrence,
  checkOccurrenceItem,
  snoozeOccurrence,
  undoOccurrenceDone,
} from '../lib/reminder-operations/occurrence-actions.js'
import {
  listOccurrences,
  searchHistory,
  type OccurrenceFeedScope,
} from '../lib/reminder-operations/occurrence-feeds.js'

export const occurrencesRouter = Router()
occurrencesRouter.use(requireUser)

// GET /api/occurrences?scope=active|upcoming|history[&cursor=<occurrenceId>]
occurrencesRouter.get('/', async (request, response) => {
  const userId = requireUserId(request)
  const scope: OccurrenceFeedScope =
    request.query.scope === 'upcoming'
      ? 'upcoming'
      : request.query.scope === 'history'
        ? 'history'
        : 'active'
  const cursor =
    typeof request.query.cursor === 'string' && request.query.cursor.length > 0
      ? request.query.cursor
      : undefined
  response.json(await listOccurrences(userId, scope, cursor))
})

occurrencesRouter.post('/:id/ack', async (request, response) => {
  const userId = requireUserId(request)
  response.json(
    await acknowledgeOccurrence(
      { userId, userAgent: request.get('user-agent') ?? undefined },
      request.params.id,
    ),
  )
})

// Undo reopens exactly one completion; it never creates a new firing or changes its schedule.
occurrencesRouter.post('/:id/undo-done', async (request, response) => {
  const userId = requireUserId(request)
  const parsed = undoDoneInputSchema.safeParse(request.body)
  if (!parsed.success) throw badRequest('Invalid completion to undo.')
  response.json(
    await undoOccurrenceDone(userId, request.params.id, parsed.data),
  )
})

occurrencesRouter.post('/:id/snooze', async (request, response) => {
  const userId = requireUserId(request)
  const parsed = snoozeInputSchema.safeParse(request.body)
  if (!parsed.success) throw badRequest('Invalid snooze choice.')
  response.json(await snoozeOccurrence(userId, request.params.id, parsed.data))
})

// Tick / untick one checklist item on one firing (TODO reminders). The checked set
// belongs to the occurrence, not the reminder, so a repeating checklist starts each
// firing blank.
//
// This deliberately does NOT acknowledge the occurrence when the last item is
// ticked: only Done clears a firing (docs/notification-behavior.md §1a), and a
// checklist you tick as you go would otherwise silently confirm itself mid-task.
occurrencesRouter.post('/:id/check', async (request, response) => {
  const userId = requireUserId(request)
  const parsed = checkItemInputSchema.safeParse(request.body)
  if (!parsed.success) throw badRequest('Invalid checklist item.')
  response.json(
    await checkOccurrenceItem(userId, request.params.id, parsed.data),
  )
})

// Silence an escalation alarm: stop the alarm but keep the occurrence FIRED so it
// keeps nagging (and never escalates again — escalationSilencedAt suppresses the
// sweep and the on-device escalation alarm). Unlike ack/snooze this does NOT
// dismiss the notification; it downgrades it across every device.
occurrencesRouter.post('/:id/silence', async (request, response) => {
  const userId = requireUserId(request)
  const existing = await actionableOccurrence(request.params.id, userId)
  if (!existing) throw notFound('Occurrence not found.')
  const personal = await personalOccurrence(existing, userId)

  // Silence only means something for a nagging occurrence. It must NEVER touch a
  // terminal one: a device can queue a silence and an ack for the same occurrence
  // and drain them in one batch — without this guard the trailing silence flipped
  // the just-ACKNOWLEDGED occurrence back to FIRED, resurrecting a done reminder.
  if (
    personal.status !== 'FIRED' &&
    personal.status !== 'ESCALATED' &&
    personal.status !== 'SNOOZED'
  ) {
    response.json({ occurrence: toOccurrence(personal) })
    return
  }

  if (userId !== existing.userId) {
    const state = await prisma.recipientAlertState.upsert({
      where: {
        occurrenceId_recipientId: {
          occurrenceId: existing.id,
          recipientId: userId,
        },
      },
      create: {
        occurrenceId: existing.id,
        recipientId: userId,
        escalationSilencedAt: new Date(),
      },
      update: {
        escalationSilencedAt: personal.escalationSilencedAt ?? new Date(),
        snoozedUntil: null,
      },
    })
    const updated = occurrenceForActor(existing, userId, state)
    await silenceEverywhere(userId, updated)
    broadcast(userId, {
      type: 'occurrence.changed',
      occurrence: toOccurrence(updated),
    })
    broadcast(userId, {
      type: 'reminder.changed',
      reminderId: existing.reminderId,
    })
    await broadcastAssignmentProgress(existing.reminderId)
    response.json({ occurrence: toOccurrence(updated) })
    return
  }

  const changed = await prisma.reminderOccurrence.updateMany({
    where: {
      id: existing.id,
      status: { in: ['FIRED', 'ESCALATED', 'SNOOZED'] },
    },
    // Back to FIRED (still nagging); keep firedAt as the original anchor. The
    // silenced stamp is what stops re-escalation, not the status.
    data: {
      status: 'FIRED',
      escalationSilencedAt: existing.escalationSilencedAt ?? new Date(),
      snoozedUntil: null,
    },
  })
  const updated = await prisma.reminderOccurrence.findUniqueOrThrow({
    where: { id: existing.id },
    include: { reminder: true },
  })
  if (changed.count === 0) {
    response.json({ occurrence: toOccurrence(updated) })
    return
  }

  await silenceEverywhere(userId, updated)
  broadcast(userId, {
    type: 'occurrence.changed',
    occurrence: toOccurrence(updated),
  })
  await broadcastAssignmentProgress(existing.reminderId)
  response.json({ occurrence: toOccurrence(updated) })
})

/**
 * Tell every device to stop the alarm but keep the soft nag for this occurrence.
 * The downgraded nag carries the firing's own text, so a checklist still lists
 * only what is unticked.
 */
async function silenceEverywhere(
  userId: string,
  occurrence: ReminderOccurrence & {
    reminder: Parameters<typeof notificationTitle>[0] &
      Parameters<typeof notificationBody>[0]
  },
): Promise<void> {
  broadcast(userId, { type: 'silence', occurrenceId: occurrence.id })
  // No tones here, deliberately. What the alarm drops back to is a soft nag, which
  // should re-sound in the reminder's soft tone — but the device already has that:
  // an escalation upgrades the base occurrence in place, so the armed base alarm is
  // this firing's pre-escalation form, tones included. `AlarmService.silenceOccurrence`
  // reads it from there, which is also the only thing that can work for the two
  // silences that involve no push at all (the shade action and the car reply).
  await dispatchToUser(userId, {
    type: 'silence',
    occurrenceId: occurrence.id,
    title: notificationTitle(occurrence.reminder),
    body: notificationBody(
      occurrence.reminder,
      toCheckedItemIds(occurrence.checkedItems),
    ),
    alarm: false,
  })
}

/**
 * POST /api/occurrences/history/search, body `{ q, cursor? }`: History filtered
 * by a search, paged like History. A POST so the term travels in the body: the
 * server's access log records request URLs, and a search can be as personal as a
 * medication name. The term is never logged.
 */
occurrencesRouter.post('/history/search', async (request, response) => {
  const userId = requireUserId(request)
  const parsed = historySearchSchema.safeParse(request.body ?? {})
  if (!parsed.success) throw badRequest('Invalid search.')
  response.json(
    await searchHistory(userId, parsed.data.q, parsed.data.cursor || undefined),
  )
})
