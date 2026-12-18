/**
 * Auth middleware. `attachUser` resolves the session cookie into
 * `request.userId` for every request; `requireUser` rejects anonymous callers.
 * Data routes then scope every query to `requireUserId(request)`.
 */
import type { NextFunction, Request, Response } from 'express'
import { resolveUserId } from './auth-session.js'
import { clientOrigins } from './env.js'
import { forbidden, unauthorized } from './http-error.js'

export async function attachUser(
  request: Request,
  response: Response,
  next: NextFunction,
): Promise<void> {
  try {
    request.userId = await resolveUserId(request, response)
    next()
  } catch (error) {
    next(error)
  }
}

export function requireUser(
  request: Request,
  _response: Response,
  next: NextFunction,
): void {
  if (!request.userId) {
    next(unauthorized('Sign in to continue.'))
    return
  }
  next()
}

/** Returns the authenticated user id or throws 401. Use inside route handlers. */
export function requireUserId(request: Request): string {
  if (!request.userId) {
    throw unauthorized('Sign in to continue.')
  }
  return request.userId
}

/** Refuse a call whose Origin is not one of the app's web origins. */
export function assertSameOrigin(request: Request): void {
  const origin = request.get('origin')
  if (!origin || !clientOrigins.includes(origin)) {
    throw forbidden('This request must come from the Persistent app.')
  }
}
