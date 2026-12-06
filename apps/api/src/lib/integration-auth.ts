/**
 * Bearer-token auth for the integration API. The only way an OAuth access token
 * authenticates anything: it is checked here, under `/api/integration`, and
 * nowhere else, so a token can never reach sign-in, account, sharing, export or
 * deletion routes. Cookie sessions are ignored on this surface for the same reason.
 */
import type { IncomingMessage } from 'node:http'
import type { NextFunction, Request, Response } from 'express'
import { INTEGRATION_SCOPE } from '@persistent/shared'
import { resolveAccessToken, type AccessTokenOwner } from './oauth/server.js'

/** The bearer token in an Authorization header, or null. */
export function readBearerToken(request: IncomingMessage): string | null {
  const header = request.headers.authorization
  if (typeof header !== 'string') return null
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
  return match?.[1] ?? null
}

/** Resolve the request's bearer token to an owner holding the integration scope, or null. */
export async function resolveIntegrationToken(
  request: IncomingMessage,
): Promise<AccessTokenOwner | null> {
  const token = readBearerToken(request)
  if (!token) return null
  const owner = await resolveAccessToken(token)
  if (!owner) return null
  if (!owner.scope.split(' ').includes(INTEGRATION_SCOPE)) return null
  return owner
}

/**
 * Require a valid access token, replacing any cookie identity on the request.
 * Answers 401 with `WWW-Authenticate` (RFC 6750) so an OAuth client refreshes.
 */
export async function requireIntegrationToken(
  request: Request,
  response: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const owner = await resolveIntegrationToken(request)
    if (!owner) {
      request.userId = null
      response.setHeader('WWW-Authenticate', 'Bearer error="invalid_token"')
      response.status(401).json({ error: 'invalid_token' })
      return
    }
    request.userId = owner.userId
    request.oauthGrantId = owner.grantId
    next()
  } catch (error) {
    next(error)
  }
}
