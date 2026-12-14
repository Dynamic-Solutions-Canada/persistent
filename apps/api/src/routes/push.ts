/**
 * Push registrations of native devices: FCM for Android, APNs for iOS. Tokens upsert by
 * their unique value so re-registering never duplicates rows.
 *
 * Each registration belongs to the session that made it (`PushSubscription.sessionId`):
 * signing out deletes it, and delivery skips one whose session has ended. Re-registering
 * moves a token to the caller's account and session, so a phone that changes account
 * stops receiving the previous one's reminders.
 */
import { Router } from 'express'
import {
  pushConfigSchema,
  registerSubscriptionSchema,
  unregisterSubscriptionSchema,
} from '@persistent/shared'
import { prisma } from '../lib/prisma.js'
import { requireUser, requireUserId } from '../lib/auth-middleware.js'
import { currentSessionId } from '../lib/auth-session.js'
import { badRequest, unauthorized } from '../lib/http-error.js'
import { isFcmConfigured } from '../lib/delivery/index.js'

export const pushRouter = Router()
pushRouter.use(requireUser)

pushRouter.get('/config', async (request, response) => {
  requireUserId(request)
  response.json(pushConfigSchema.parse({ fcmEnabled: isFcmConfigured() }))
})

pushRouter.post('/subscriptions', async (request, response) => {
  const userId = requireUserId(request)
  const parsed = registerSubscriptionSchema.safeParse(request.body)
  if (!parsed.success) throw badRequest('Invalid subscription payload.')

  const endpoint = parsed.data.token
  const sessionId = await currentSessionId(request, userId)
  if (!sessionId) throw unauthorized('Sign in to continue.')

  await prisma.pushSubscription.upsert({
    where: { endpoint },
    update: {
      userId,
      sessionId,
      ...(parsed.data.locale ? { locale: parsed.data.locale } : {}),
      kind: parsed.data.kind,
      userAgent: readUserAgent(request),
    },
    create: {
      userId,
      sessionId,
      kind: parsed.data.kind,
      endpoint,
      ...(parsed.data.locale ? { locale: parsed.data.locale } : {}),
      userAgent: readUserAgent(request),
    },
  })

  const subscriptions = await prisma.pushSubscription.count({
    where: { userId },
  })
  response.status(201).json({ subscriptions })
})

pushRouter.delete('/subscriptions', async (request, response) => {
  const userId = requireUserId(request)
  const parsed = unregisterSubscriptionSchema.safeParse(request.body)
  if (!parsed.success) throw badRequest('Invalid unsubscribe payload.')

  const result = await prisma.pushSubscription.deleteMany({
    where: { userId, endpoint: parsed.data.endpointOrToken },
  })
  response.json({ removed: result.count > 0 })
})

function readUserAgent(request: {
  headers: Record<string, unknown>
}): string | undefined {
  const value = request.headers['user-agent']
  return typeof value === 'string' && value.length > 0
    ? value.slice(0, 256)
    : undefined
}
