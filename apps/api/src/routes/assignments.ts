import { recipientEmailLocale } from '../lib/email-locale.js'
/** Create an assignee-owned reminder and expose creator-only progress. */
import { Router } from 'express'
import { assignmentCreateSchema, type Assignment } from '@persistent/shared'
import { Prisma } from '../generated/prisma/client.js'
import { prisma } from '../lib/prisma.js'
import { requireUser, requireUserId } from '../lib/auth-middleware.js'
import {
  badRequest,
  notFound,
  tooManyRequests,
  HttpError,
} from '../lib/http-error.js'
import { notifyRequest } from '../lib/share-requests.js'
import { buildAssignmentInvitationEmail } from '../lib/share-invitation-email.js'
import { clientOrigins } from '../lib/env.js'
import {
  isEmailConfigured,
  sendCloudflareEmail,
} from '../lib/cloudflare-email.js'
import { rateLimit } from '../lib/rate-limit.js'
import { describeError, logger } from '../lib/logger.js'
import { broadcast } from '../lib/realtime.js'

export const assignmentsRouter = Router()
assignmentsRouter.use(requireUser)

/** Address suggestions are shared with the Share dialog, scoped to this creator. */
async function rememberRecipient(
  creatorId: string,
  email: string,
): Promise<void> {
  await prisma.shareRecipient.upsert({
    where: { ownerId_email: { ownerId: creatorId, email } },
    create: { ownerId: creatorId, email },
    update: { lastSharedAt: new Date() },
  })
}

/** Deliver only an invitation, never the reminder title or medical details. */
async function sendAssignmentInvitation(
  creatorId: string,
  email: string,
  creatorName: string,
): Promise<void> {
  if (!isEmailConfigured())
    throw new HttpError(503, 'Email invitations are unavailable right now.')
  if (
    !rateLimit(`assignment-invite:${creatorId}:${email}`, 5, 24 * 60 * 60_000)
  ) {
    throw tooManyRequests('Too many invitations sent. Try again later.')
  }
  const appUrl =
    clientOrigins[0]?.replace(/\/$/, '') ??
    'https://persistent.dynamic-solutions.ca'
  await sendCloudflareEmail({
    to: email,
    ...buildAssignmentInvitationEmail({
      ownerName: creatorName,
      email,
      appUrl,
      locale: await recipientEmailLocale(email),
    }),
  })
}

/** Creator progress includes exact completion times but no assignee account data. */
assignmentsRouter.get('/sent', async (request, response) => {
  const creatorId = requireUserId(request)
  const rows = await prisma.reminderAssignment.findMany({
    where: { creatorId },
    orderBy: { createdAt: 'desc' },
    include: {
      reminder: {
        include: {
          occurrences: { orderBy: { scheduledFor: 'desc' }, take: 20 },
        },
      },
    },
  })
  const assignments: Assignment[] = rows.map((row) => ({
    id: row.id,
    title: row.title,
    recipientEmail: row.recipientEmail,
    state: row.state,
    reminderId: row.reminderId,
    createdAt: row.createdAt.toISOString(),
    acceptedAt: row.acceptedAt?.toISOString() ?? null,
    declinedAt: row.declinedAt?.toISOString() ?? null,
    lastCompletedAt: row.lastCompletedAt?.toISOString() ?? null,
    recentFirings: (row.reminder?.occurrences ?? []).map((firing) => ({
      id: firing.id,
      scheduledFor: firing.scheduledFor.toISOString(),
      status: firing.status,
      acknowledgedAt: firing.acknowledgedAt?.toISOString() ?? null,
    })),
  }))
  response.json({ assignments })
})

assignmentsRouter.get('/received', async (request, response) => {
  const recipientId = requireUserId(request)
  const rows = await prisma.reminderAssignment.findMany({
    where: {
      recipientId,
      state: 'ACTIVE',
      reminder: { is: { userId: recipientId } },
    },
    include: { creator: { select: { email: true, displayName: true } } },
  })
  response.json({
    assignments: rows.map((row) => ({
      reminderId: row.reminderId,
      creatorName: row.creator.displayName || row.creator.email,
    })),
  })
})

assignmentsRouter.post('/', async (request, response) => {
  const creatorId = requireUserId(request)
  const parsed = assignmentCreateSchema.safeParse(request.body)
  if (!parsed.success)
    throw badRequest(parsed.error.issues[0]?.message ?? 'Invalid assignment.')
  if (
    !rateLimit(`assignment-create:${creatorId}`, 30, 24 * 60 * 60_000) ||
    !rateLimit(
      `assignment-create:${creatorId}:${parsed.data.recipientEmail}`,
      5,
      24 * 60 * 60_000,
    )
  ) {
    throw tooManyRequests('Too many assignments created. Try again later.')
  }

  const creator = await prisma.user.findUniqueOrThrow({
    where: { id: creatorId },
    select: { email: true, displayName: true },
  })
  if (parsed.data.recipientEmail === creator.email.toLowerCase()) {
    throw badRequest('Choose someone other than yourself.')
  }
  const recipient = await prisma.user.findFirst({
    where: {
      email: { equals: parsed.data.recipientEmail, mode: 'insensitive' },
    },
    select: { id: true },
  })
  if (recipient?.id === creatorId)
    throw badRequest('Choose someone other than yourself.')

  // Nothing is created for the assignee yet. An existing account is asked first
  // (REQUESTED, #35) and its reminder is made when it accepts; an unknown address
  // waits for sign-up (PENDING), which counts as accepting. Either way the
  // validated draft is kept until then.
  const assignment = await prisma.reminderAssignment.create({
    data: {
      creatorId,
      recipientId: recipient?.id ?? null,
      recipientEmail: parsed.data.recipientEmail,
      reminderId: null,
      title: parsed.data.reminder.title,
      state: recipient ? 'REQUESTED' : 'PENDING',
      draft: parsed.data.reminder as Prisma.InputJsonValue,
    },
  })

  await rememberRecipient(creatorId, parsed.data.recipientEmail)
  if (recipient) {
    await notifyRequest({
      kind: 'assignment',
      senderId: creatorId,
      recipientId: recipient.id,
      fromName: creator.displayName || creator.email,
      reminderTitle: parsed.data.reminder.title,
    })
  }
  let invitationFailed = false
  if (!recipient) {
    try {
      await sendAssignmentInvitation(
        creatorId,
        parsed.data.recipientEmail,
        creator.displayName || creator.email,
      )
    } catch (error) {
      invitationFailed = true
      logger.warn('assignment invitation failed', {
        error: describeError(error),
        assignmentId: assignment.id,
      })
    }
  }
  broadcast(creatorId, { type: 'assignment.changed' })
  response.status(201).json({
    assignmentId: assignment.id,
    invitationFailed,
    // An existing account must accept before anything starts.
    awaitingResponse: Boolean(recipient),
  })
})

assignmentsRouter.post('/sent/:id/resend', async (request, response) => {
  const creatorId = requireUserId(request)
  const assignment = await prisma.reminderAssignment.findFirst({
    where: { id: request.params.id, creatorId, state: 'PENDING' },
    include: { creator: { select: { email: true, displayName: true } } },
  })
  if (!assignment) throw notFound('Pending assignment not found.')
  await sendAssignmentInvitation(
    creatorId,
    assignment.recipientEmail,
    assignment.creator.displayName || assignment.creator.email,
  )
  response.json({ ok: true })
})

/**
 * Withdraw an assignment nobody has answered yet: an invitation to an address
 * that has not signed up (PENDING) or a request to an existing account
 * (REQUESTED). Nothing exists for the recipient yet, so this deletes the row and
 * its draft; the recipient's request card refreshes away.
 */
assignmentsRouter.delete('/sent/:id', async (request, response) => {
  const creatorId = requireUserId(request)
  const assignment = await prisma.reminderAssignment.findFirst({
    where: {
      id: request.params.id,
      creatorId,
      state: { in: ['PENDING', 'REQUESTED'] },
    },
    select: { id: true, recipientId: true },
  })
  if (!assignment) throw notFound('Pending assignment not found.')
  const deleted = await prisma.reminderAssignment.deleteMany({
    where: {
      id: assignment.id,
      creatorId,
      state: { in: ['PENDING', 'REQUESTED'] },
    },
  })
  // Accepted in the meantime: it is the assignee's reminder now.
  if (deleted.count === 0) throw notFound('Pending assignment not found.')
  broadcast(creatorId, { type: 'assignment.changed' })
  if (assignment.recipientId) {
    broadcast(assignment.recipientId, { type: 'request.changed' })
  }
  response.json({ ok: true })
})
