/**
 * Signing a desktop app in through the user's own browser (docs/auth-architecture.md,
 * "Desktop apps: signing in through the browser").
 *
 * `approve` runs in the browser, signed in: it turns that session into a one-time code and
 * sends it to the app's listener on this computer, never anywhere else. `complete` runs in the
 * app's own page, signed out: it redeems the code with the secret the app kept, and starts a
 * separate session there. Nothing here logs a code, a state or a secret.
 */
import { Router } from 'express'
import {
  browserSignInCompleteSchema,
  browserSignInRequestSchema,
} from '@persistent/shared'
import {
  assertSameOrigin,
  requireUser,
  requireUserId,
} from '../lib/auth-middleware.js'
import { createSession, setSessionCookie } from '../lib/auth-session.js'
import { HandoffCodes } from '../lib/handoff-codes.js'
import { badRequest, tooManyRequests } from '../lib/http-error.js'
import { logger } from '../lib/logger.js'
import { prisma } from '../lib/prisma.js'
import { rateLimit } from '../lib/rate-limit.js'
import { toSessionUser } from '../lib/serializers.js'

export const browserSignInRouter = Router()

/** Long enough for the redirect and the app's page to wake; the app redeems it at once. */
const codes = new HandoffCodes(2 * 60_000)

/** At most 30 attempts per client address per 10 minutes, per step. */
function assertAllowed(ip: string | undefined, step: string): void {
  if (!rateLimit(`browser-sign-in:${step}:${ip}`, 30, 10 * 60_000))
    throw tooManyRequests('Too many attempts. Try again later.')
}

browserSignInRouter.post('/approve', requireUser, (request, response) => {
  const userId = requireUserId(request)
  assertSameOrigin(request)
  assertAllowed(request.ip, 'approve')
  const parsed = browserSignInRequestSchema.safeParse(request.body)
  if (!parsed.success) throw badRequest('This sign-in request is not valid.')

  // The address is fixed to this computer: only the port comes from the request.
  const target = new URL(`http://127.0.0.1:${parsed.data.port}/signed-in`)
  target.searchParams.set('code', codes.issue(userId, parsed.data.challenge))
  target.searchParams.set('state', parsed.data.state)
  response.setHeader('Cache-Control', 'no-store')
  response.json({ redirectTo: target.toString() })
})

browserSignInRouter.post('/complete', async (request, response) => {
  assertAllowed(request.ip, 'complete')
  const parsed = browserSignInCompleteSchema.safeParse(request.body)
  const userId = parsed.success
    ? codes.consume(parsed.data.code, parsed.data.verifier)
    : null
  const user = userId
    ? await prisma.user.findUnique({ where: { id: userId } })
    : null
  if (!user) {
    logger.warn('browser sign-in refused', {
      reason: 'invalid or expired code',
    })
    throw badRequest('That code is invalid or expired.')
  }

  const session = await createSession(user.id, request)
  setSessionCookie(response, session.secret, session.expiresAt)
  response.json({ user: toSessionUser(user) })
})
