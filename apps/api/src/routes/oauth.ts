/**
 * OAuth endpoints (`/api/oauth`): the consent page's client lookup and approval,
 * the token and revocation endpoints Home Assistant calls, and the signed-in
 * user's list of connected apps. The protocol lives in lib/oauth/server.ts; see
 * docs/home-assistant-integration.md.
 *
 * The token and revocation endpoints take form-encoded bodies, as RFC 6749 and
 * RFC 7009 require, and answer errors in the RFC's `{ error }` shape rather
 * than the app's localized errors, because their caller is an OAuth library.
 */
import express, { Router, type Response } from 'express'
import { oauthApproveInputSchema } from '@persistent/shared'
import { requireUser, requireUserId } from '../lib/auth-middleware.js'
import { badRequest, notFound, tooManyRequests } from '../lib/http-error.js'
import { rateLimit } from '../lib/rate-limit.js'
import {
  OAuthError,
  approveAuthorization,
  exchangeAuthorizationCode,
  listUserGrants,
  refreshTokens,
  revokeByToken,
  revokeUserGrant,
  validateAuthorizeRequest,
} from '../lib/oauth/server.js'

export const oauthRouter = Router()

const formBody = express.urlencoded({ extended: false, limit: '16kb' })

/** A form field as a string, or undefined when it is missing or repeated. */
function field(body: unknown, name: string): string | undefined {
  const value = (body as Record<string, unknown> | undefined)?.[name]
  return typeof value === 'string' ? value : undefined
}

/** Send an RFC 6749 section 5.2 error. */
function sendOAuthError(response: Response, error: OAuthError): void {
  const status = error.error === 'invalid_client' ? 401 : 400
  response.status(status).json({
    error: error.error,
    error_description: error.description,
  })
}

/** Run a token-endpoint handler, turning OAuthError into the RFC shape. */
async function answerOAuth(
  response: Response,
  handler: () => Promise<unknown>,
): Promise<void> {
  // Token responses must never be cached (RFC 6749 section 5.1).
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('Pragma', 'no-cache')
  try {
    const body = await handler()
    response.json(body)
  } catch (error) {
    if (error instanceof OAuthError) {
      sendOAuthError(response, error)
      return
    }
    throw error
  }
}

// GET /api/oauth/client?client_id=&redirect_uri=&scope=&code_challenge_method=
// The consent page asks who is asking before it shows anything. An invalid
// request is answered here and never redirected, since its redirect is untrusted.
oauthRouter.get('/client', (request, response) => {
  const query = request.query
  try {
    const info = validateAuthorizeRequest({
      clientId: field(query, 'client_id') ?? '',
      redirectUri: field(query, 'redirect_uri') ?? '',
      scope: field(query, 'scope'),
      codeChallengeMethod: field(query, 'code_challenge_method') ?? '',
    })
    response.json({
      clientId: field(query, 'client_id'),
      name: info.clientName,
      scope: info.scope,
    })
  } catch (error) {
    if (error instanceof OAuthError) throw badRequest(error.description)
    throw error
  }
})

// POST /api/oauth/authorize: the signed-in user approved. Returns where to send the browser.
oauthRouter.post('/authorize', requireUser, async (request, response) => {
  const userId = requireUserId(request)
  const parsed = oauthApproveInputSchema.safeParse(request.body)
  if (!parsed.success) throw badRequest('Invalid authorization request.')
  try {
    const redirectUrl = await approveAuthorization(userId, parsed.data)
    response.json({ redirectUrl })
  } catch (error) {
    if (error instanceof OAuthError) throw badRequest(error.description)
    throw error
  }
})

// POST /api/oauth/token (form-encoded)
oauthRouter.post('/token', formBody, async (request, response) => {
  if (!rateLimit(`oauth-token:${request.ip}`, 30, 60_000)) {
    throw tooManyRequests('Too many requests. Try again later.')
  }
  const body = request.body as unknown
  const grantType = field(body, 'grant_type')
  const clientId = field(body, 'client_id') ?? ''

  await answerOAuth(response, async () => {
    if (grantType === 'authorization_code') {
      return exchangeAuthorizationCode({
        code: field(body, 'code') ?? '',
        clientId,
        redirectUri: field(body, 'redirect_uri') ?? '',
        codeVerifier: field(body, 'code_verifier') ?? '',
      })
    }
    if (grantType === 'refresh_token') {
      return refreshTokens({
        refreshToken: field(body, 'refresh_token') ?? '',
        clientId,
      })
    }
    throw new OAuthError('unsupported_grant_type', 'Unsupported grant type.')
  })
})

// POST /api/oauth/revoke (form-encoded, RFC 7009). Always 200, so it reveals nothing.
oauthRouter.post('/revoke', formBody, async (request, response) => {
  if (!rateLimit(`oauth-revoke:${request.ip}`, 30, 60_000)) {
    throw tooManyRequests('Too many requests. Try again later.')
  }
  const token = field(request.body, 'token')
  const clientId = field(request.body, 'client_id')
  if (token && clientId) await revokeByToken(token, clientId)
  response.status(200).end()
})

// GET /api/oauth/grants: Settings > Connected apps.
oauthRouter.get('/grants', requireUser, async (request, response) => {
  const userId = requireUserId(request)
  response.json({ grants: await listUserGrants(userId) })
})

// DELETE /api/oauth/grants/:id
oauthRouter.delete('/grants/:id', requireUser, async (request, response) => {
  const userId = requireUserId(request)
  const revoked = await revokeUserGrant(userId, String(request.params.id))
  if (!revoked) throw notFound('Connected app not found.')
  response.status(204).end()
})
