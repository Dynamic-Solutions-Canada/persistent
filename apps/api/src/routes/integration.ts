/**
 * Integration API v1 (`/api/integration/v1`): what Home Assistant reads and does,
 * authenticated only by an OAuth bearer token (lib/integration-auth.ts). Shapes are
 * the versioned contract in packages/shared/src/integration.ts; the event stream
 * is in lib/integration-events.ts. See docs/home-assistant-integration.md.
 *
 * Visibility matches the app: the account's own reminders plus those shared with
 * or assigned to it. Actions reuse the app's own Done, snooze and create code.
 */
import crypto from 'node:crypto'
import { Router, type Request } from 'express'
import { DateTime } from 'luxon'
import {
  integrationCreateReminderSchema,
  integrationSnoozeSchema,
  reminderInputSchema,
  type IntegrationCreateReminder,
  type OccurrenceStatus,
  type ReminderInputParsed,
} from '@persistent/shared'
import { prisma } from '../lib/prisma.js'
import { requireUserId } from '../lib/auth-middleware.js'
import { requireIntegrationToken } from '../lib/integration-auth.js'
import { badRequest, notFound, tooManyRequests } from '../lib/http-error.js'
import { rateLimit } from '../lib/rate-limit.js'
import { createReminder } from '../lib/reminder-create.js'
import {
  acknowledgeOccurrence,
  snoozeOccurrence,
} from '../lib/occurrence-actions.js'
import { occurrenceForActor } from '../lib/recipient-alert-state.js'
import {
  toIntegrationFiring,
  toIntegrationReminder,
} from '../lib/integration-serializers.js'

export const integrationRouter = Router()

/** Firings that still need attention, as in the app's Current list. */
const ACTIVE_STATUSES: OccurrenceStatus[] = ['FIRED', 'ESCALATED', 'SNOOZED']
/** How far in the past an explicit `at` may be (clock skew), before it is rejected. */
const PAST_TOLERANCE_MS = 60_000
/** Who the ack log names for actions taken through this API. */
const CLIENT_LABEL = 'integration-api'

integrationRouter.use(requireIntegrationToken)

// One budget per grant for everything, so a looping automation cannot flood an account.
integrationRouter.use((request, _response, next) => {
  if (!rateLimit(`integration:${request.oauthGrantId}`, 120, 60_000)) {
    next(tooManyRequests('Too many requests. Try again later.'))
    return
  }
  next()
})

/** Where clause for reminders the account can see. */
function visibleTo(userId: string) {
  return {
    OR: [{ userId }, { shares: { some: { recipientId: userId } } }],
  }
}

/** Load a firing's reminder after an action, for the response. */
async function firingResponse(occurrenceId: string, userId: string) {
  const row = await prisma.reminderOccurrence.findUniqueOrThrow({
    where: { id: occurrenceId },
    include: {
      reminder: true,
      recipientAlerts: { where: { recipientId: userId } },
    },
  })
  const personal = occurrenceForActor(row, userId, row.recipientAlerts[0])
  return { firing: toIntegrationFiring(personal, row.reminder, userId) }
}

/**
 * Turn the focused create input into a full reminder in the user's time zone:
 * a one-shot at the requested minute, a checklist when items were given.
 *
 * @throws 400 when `at` is more than a minute in the past or the result is invalid.
 */
function toReminderInput(
  input: IntegrationCreateReminder,
  timeZone: string,
): ReminderInputParsed {
  const now = DateTime.now()
  const when = input.at
    ? DateTime.fromISO(input.at)
    : now.plus({ minutes: input.inMinutes ?? 0 })
  if (when.toMillis() < now.toMillis() - PAST_TOLERANCE_MS) {
    throw badRequest('Reminder time is in the past.')
  }

  const local = when.setZone(timeZone || 'UTC')
  const checklist = input.checklist ?? []
  const parsed = reminderInputSchema.safeParse({
    title: input.title,
    details: input.notes ?? null,
    type: checklist.length > 0 ? 'TODO' : 'NONE',
    typeData:
      checklist.length > 0
        ? {
            items: checklist.map((text) => ({
              id: crypto.randomUUID(),
              text,
            })),
          }
        : {},
    schedule: { kind: 'once', timesOfDay: [local.toFormat('HH:mm')] },
    persistence: input.alarm ? 'ALARM' : 'PERSISTENT',
    startDate: local.toISODate(),
  })
  if (!parsed.success) {
    throw badRequest(parsed.error.issues[0]?.message ?? 'Invalid reminder.')
  }
  return parsed.data
}

/** The `:id` route parameter. */
function idParam(request: Request): string {
  return String(request.params.id)
}

// GET /account
integrationRouter.get('/account', async (request, response) => {
  const userId = requireUserId(request)
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { id: true, displayName: true },
  })
  response.json({ account: user })
})

// GET /reminders
integrationRouter.get('/reminders', async (request, response) => {
  const userId = requireUserId(request)
  const rows = await prisma.reminder.findMany({
    where: visibleTo(userId),
    orderBy: { createdAt: 'desc' },
    take: 500,
  })
  response.json({
    reminders: rows.map((row) => toIntegrationReminder(row, userId)),
  })
})

// GET /firings: what is nagging now, as each viewer sees it.
integrationRouter.get('/firings', async (request, response) => {
  const userId = requireUserId(request)
  const rows = await prisma.reminderOccurrence.findMany({
    where: {
      status: { in: ACTIVE_STATUSES },
      OR: [
        { userId },
        { reminder: { shares: { some: { recipientId: userId } } } },
      ],
    },
    include: {
      reminder: true,
      recipientAlerts: { where: { recipientId: userId } },
    },
    orderBy: { scheduledFor: 'desc' },
    take: 200,
  })
  response.json({
    firings: rows.map((row) =>
      toIntegrationFiring(
        occurrenceForActor(row, userId, row.recipientAlerts[0]),
        row.reminder,
        userId,
      ),
    ),
  })
})

// POST /reminders
integrationRouter.post('/reminders', async (request, response) => {
  const userId = requireUserId(request)
  const parsed = integrationCreateReminderSchema.safeParse(request.body)
  if (!parsed.success) {
    throw badRequest(parsed.error.issues[0]?.message ?? 'Invalid reminder.')
  }

  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { timeZone: true },
  })
  const input = toReminderInput(parsed.data, user.timeZone)
  const { reminder } = await createReminder(userId, input, [])
  response
    .status(201)
    .json({ reminder: toIntegrationReminder(reminder, userId) })
})

// POST /firings/:id/complete
integrationRouter.post('/firings/:id/complete', async (request, response) => {
  const userId = requireUserId(request)
  const occurrence = await acknowledgeOccurrence(
    idParam(request),
    userId,
    CLIENT_LABEL,
  )
  response.json(await firingResponse(occurrence.id, userId))
})

// POST /firings/:id/snooze
integrationRouter.post('/firings/:id/snooze', async (request, response) => {
  const userId = requireUserId(request)
  const parsed = integrationSnoozeSchema.safeParse(request.body)
  if (!parsed.success) throw badRequest('Invalid snooze choice.')

  const snoozedUntil = new Date(Date.now() + parsed.data.minutes * 60_000)
  const occurrence = await snoozeOccurrence(
    idParam(request),
    userId,
    snoozedUntil,
  )
  response.json(await firingResponse(occurrence.id, userId))
})

// Unknown paths under v1.
integrationRouter.use((_request, _response, next) => {
  next(notFound('Not found.'))
})
