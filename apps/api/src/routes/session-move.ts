/**
 * The three redirects that move a signed-in browser to the public address
 * (`lib/session-move.ts`, docs/auth-architecture.md). Every step answers with a redirect, so
 * the tab never shows an API response, and every failure lands on the target signed out rather
 * than in a loop. Nothing here logs a code, a state or a session.
 */
import { Router, type Request, type Response } from 'express'
import { clientOrigins, env } from '../lib/env.js'
import { logger } from '../lib/logger.js'
import { rateLimit } from '../lib/rate-limit.js'
import {
  createSession,
  readCookie,
  resolveUserId,
  setSessionCookie,
  writeCookie,
} from '../lib/auth-session.js'
import {
  MOVE_STATE_COOKIE,
  MOVE_STATE_MAX_AGE_SECONDS,
  consumeMoveCode,
  hashToken,
  isRequestFor,
  issueMoveCode,
  newToken,
  safeReturnPath,
  sessionMoveConfig,
} from '../lib/session-move.js'

export const sessionMoveRouter = Router()

/** The configured move, read once: the hosts never come from a request. */
const move = sessionMoveConfig(env.MOVE_SESSIONS_TO, clientOrigins)

/** Redirect without caching or a referrer, since the URL may carry a code. */
function redirect(response: Response, location: string): void {
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('Referrer-Policy', 'no-referrer')
  response.redirect(302, location)
}

/** At most 30 moves per client address per 10 minutes, per step. */
function allowed(request: Request, step: string): boolean {
  return rateLimit(`session-move:${step}:${request.ip}`, 30, 10 * 60_000)
}

// 1. On the target: remember a random state in this browser and ask the original host.
sessionMoveRouter.get('/start', (request, response) => {
  if (!move) {
    redirect(response, safeReturnPath(request.query.path))
    return
  }
  const path = safeReturnPath(request.query.path)
  if (
    !isRequestFor(request.get('host'), move.target) ||
    !allowed(request, 'start')
  ) {
    redirect(response, `${move.target}${path}`)
    return
  }

  const state = newToken()
  writeCookie(response, MOVE_STATE_COOKIE, state, MOVE_STATE_MAX_AGE_SECONDS)
  const issue = new URL('/api/auth/move/issue', move.source)
  issue.searchParams.set('s', hashToken(state))
  issue.searchParams.set('path', path)
  redirect(response, issue.toString())
})

// 2. On the original host: turn this host's session into a code bound to the state's hash.
sessionMoveRouter.get('/issue', async (request, response) => {
  if (!move) {
    redirect(response, '/')
    return
  }
  const path = safeReturnPath(request.query.path)
  const complete = new URL('/api/auth/move/complete', move.target)
  complete.searchParams.set('path', path)

  const stateHash = request.query.s
  const validHash =
    typeof stateHash === 'string' && /^[A-Za-z0-9_-]{43}$/.test(stateHash)
  if (
    !isRequestFor(request.get('host'), move.source) ||
    !validHash ||
    !allowed(request, 'issue')
  ) {
    redirect(response, complete.toString())
    return
  }

  const userId = await resolveUserId(request)
  if (userId) {
    complete.searchParams.set('code', issueMoveCode(userId, stateHash))
  }
  redirect(response, complete.toString())
})

// 3. On the target: start a session only for a fresh code bound to this browser's state.
sessionMoveRouter.get('/complete', async (request, response) => {
  const path = safeReturnPath(request.query.path)
  if (!move || !isRequestFor(request.get('host'), move.target)) {
    redirect(response, path)
    return
  }

  const state = readCookie(request.headers.cookie ?? '', MOVE_STATE_COOKIE)
  writeCookie(response, MOVE_STATE_COOKIE, '', 0)
  const code = request.query.code

  if (state && typeof code === 'string' && code.length > 0) {
    const userId = consumeMoveCode(code, state)
    if (userId) {
      const session = await createSession(userId, request)
      setSessionCookie(response, session.secret, session.expiresAt)
      logger.info('session moved', { userId })
    } else {
      logger.warn('session move refused', { reason: 'invalid or expired code' })
    }
  }

  redirect(response, path)
})

/** The target origin the page should move to, or null when moving is off. */
export function sessionMoveTarget(): string | null {
  return move?.target ?? null
}
