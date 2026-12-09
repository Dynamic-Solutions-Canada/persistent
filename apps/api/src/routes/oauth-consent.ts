/**
 * Signed-in routes behind the consent page and Settings > Connected apps:
 * read a pending connection request, approve or deny it, list the assistants
 * connected to this account and disconnect one. Cookie-authenticated like the
 * rest of /api; a bearer token is never accepted here.
 *
 * Approving hands an assistant access to the account, so it also requires a
 * same-origin `Origin` header, on top of the session cookie's SameSite
 * protection. Deny and disconnect only take access away, and disconnect must
 * also work from the native hosts, whose web views send other origins.
 */
import { Router, type Request } from 'express'
import { clientOrigins } from '../lib/env.js'
import { requireUser, requireUserId } from '../lib/auth-middleware.js'
import { forbidden } from '../lib/http-error.js'
import {
  approveAuthorizationRequest,
  consentRequest,
  denyAuthorizationRequest,
} from '../lib/oauth/authorization-requests.js'
import { disconnectApp, listConnectedApps } from '../lib/oauth/grants.js'
import { mcpResourceUrl } from '../lib/oauth/config.js'

export const oauthConsentRouter = Router()
oauthConsentRouter.use(requireUser)

/** Refuse a call whose Origin is not one of the app's web origins. */
function assertSameOrigin(request: Request): void {
  const origin = request.get('origin')
  if (!origin || !clientOrigins.includes(origin)) {
    throw forbidden('This request must come from the Persistent app.')
  }
}

oauthConsentRouter.get('/requests/:id', async (request, response) => {
  response.setHeader('Cache-Control', 'no-store')
  response.json(await consentRequest(request.params.id))
})

oauthConsentRouter.post('/requests/:id/approve', async (request, response) => {
  const userId = requireUserId(request)
  assertSameOrigin(request)
  const redirectTo = await approveAuthorizationRequest(
    userId,
    request.params.id,
  )
  response.json({ redirectTo })
})

oauthConsentRouter.post('/requests/:id/deny', async (request, response) => {
  response.json({
    redirectTo: await denyAuthorizationRequest(request.params.id),
  })
})

oauthConsentRouter.get('/grants', async (request, response) => {
  const userId = requireUserId(request)
  response.json({
    apps: await listConnectedApps(userId),
    mcpUrl: mcpResourceUrl,
  })
})

oauthConsentRouter.delete('/grants/:id', async (request, response) => {
  const userId = requireUserId(request)
  await disconnectApp(userId, request.params.id)
  response.json({ ok: true })
})
