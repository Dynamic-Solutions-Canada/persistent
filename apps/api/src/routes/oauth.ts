/**
 * The OAuth 2.1 authorization server that lets an AI assistant act on a user's
 * reminders through the MCP endpoint (docs/agent-access-architecture.md).
 *
 * - Discovery: RFC 9728 protected-resource metadata and RFC 8414 server metadata.
 * - /oauth/authorize: our own, so responses carry `iss` (RFC 9207) and the user
 *   approves on the consent page; it validates everything before storing the
 *   request and redirecting the browser.
 * - /oauth/token, /oauth/register, /oauth/revoke: the MCP SDK's handlers over our
 *   provider and clients store (lib/oauth), which give spec-shaped errors, form
 *   parsing, CORS and their own rate limits.
 *
 * Mounted before the session resolver: none of these read the session cookie.
 * Served only on the canonical origin; other hosts get 404.
 */
import { Router, type NextFunction, type Request, type Response } from 'express'
import { clientRegistrationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/register.js'
import { revocationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/revoke.js'
import { tokenHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/token.js'
import { redirectUriMatches } from '@modelcontextprotocol/sdk/server/auth/handlers/authorize.js'
import { rateLimit } from '../lib/rate-limit.js'
import { logger } from '../lib/logger.js'
import { findClient } from '../lib/oauth/clients.js'
import { oauthProvider } from '../lib/oauth/tokens.js'
import {
  authorizationResponseUrl,
  createAuthorizationRequest,
} from '../lib/oauth/authorization-requests.js'
import {
  AUTHORIZATION_SERVER_METADATA_PATH,
  consentPageUrl,
  defaultScopes,
  isCanonicalRequest,
  issuer,
  mcpResourceUrl,
  OAUTH_PATHS,
  parseScopes,
  PROTECTED_RESOURCE_PATHS,
  supportedScopes,
} from '../lib/oauth/config.js'

/** Authorization requests allowed per IP per 15 minutes. */
const AUTHORIZE_REQUESTS_PER_IP = 60
/** PKCE S256 challenges are 43 base64url characters; allow the RFC 7636 range. */
const CODE_CHALLENGE_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/
const MAX_STATE_LENGTH = 1024
/**
 * Token and registration requests allowed per IP (per 15 minutes and per hour).
 * Far above the SDK's defaults (50 and 20): an assistant's backend calls from a
 * few shared addresses for all of its users, and Claude registers a new client
 * for every fresh connection. Unused registrations are pruned after a week.
 */
const TOKEN_REQUESTS_PER_IP = 1_000
const REGISTRATIONS_PER_IP = 500

export const oauthRouter = Router()

/**
 * Only the canonical origin answers these routes: tokens are bound to its MCP
 * URL. Applied per route, because this router is mounted at the root.
 */
export function canonicalOnly(
  request: Request,
  response: Response,
  next: NextFunction,
): void {
  if (isCanonicalRequest(request)) {
    next()
    return
  }
  response.status(404).json({ error: 'not_found' })
}

/** RFC 9728: what this resource is and which server issues its tokens. */
const protectedResourceMetadata = {
  resource: mcpResourceUrl,
  authorization_servers: [issuer],
  scopes_supported: supportedScopes,
  bearer_methods_supported: ['header'],
  resource_name: 'Persistent',
  resource_documentation: `${issuer}/help#ai-assistants`,
}

/** RFC 8414, including the CIMD and RFC 9207 capability flags. */
const authorizationServerMetadata = {
  issuer,
  authorization_endpoint: `${issuer}${OAUTH_PATHS.authorize}`,
  token_endpoint: `${issuer}${OAUTH_PATHS.token}`,
  registration_endpoint: `${issuer}${OAUTH_PATHS.register}`,
  revocation_endpoint: `${issuer}${OAUTH_PATHS.revoke}`,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'],
  revocation_endpoint_auth_methods_supported: ['none'],
  scopes_supported: supportedScopes,
  client_id_metadata_document_supported: true,
  authorization_response_iss_parameter_supported: true,
  service_documentation: `${issuer}/help#ai-assistants`,
}

/** Serve a public JSON metadata document, readable cross-origin. */
function sendMetadata(response: Response, body: object): void {
  response.setHeader('Cache-Control', 'public, max-age=3600')
  response.setHeader('Access-Control-Allow-Origin', '*')
  response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
  response.json(body)
}

for (const path of PROTECTED_RESOURCE_PATHS) {
  oauthRouter.get(path, canonicalOnly, (_request, response) =>
    sendMetadata(response, protectedResourceMetadata),
  )
}
oauthRouter.get(
  AUTHORIZATION_SERVER_METADATA_PATH,
  canonicalOnly,
  (_request, response) => sendMetadata(response, authorizationServerMetadata),
)

/** A single string parameter, or undefined when absent or repeated. */
function stringParam(
  source: Record<string, unknown>,
  name: string,
): string | undefined {
  const value = source[name]
  return typeof value === 'string' ? value : undefined
}

/**
 * Refuse a request whose client or redirect URI cannot be trusted. Per OAuth,
 * these errors are shown to the user rather than redirected anywhere.
 */
function refuseUntrusted(response: Response, description: string): void {
  response.status(400).json({
    error: 'invalid_request',
    error_description: description,
  })
}

/**
 * The authorization endpoint. Validates the client and redirect URI first; once
 * those are trusted, every further error is redirected back to the client with
 * `state` and `iss`. A valid request is stored and the browser sent to the
 * consent page with only the request's id.
 */
async function authorize(request: Request, response: Response): Promise<void> {
  response.setHeader('Cache-Control', 'no-store')
  if (
    !rateLimit(
      `oauth-authorize:${request.ip}`,
      AUTHORIZE_REQUESTS_PER_IP,
      15 * 60_000,
    )
  ) {
    response.status(429).json({
      error: 'too_many_requests',
      error_description: 'Too many connection attempts. Try again later.',
    })
    return
  }

  const params = (
    request.method === 'POST' ? (request.body ?? {}) : request.query
  ) as Record<string, unknown>

  // Phase 1: who is asking, and where the answer may be sent.
  const clientId = stringParam(params, 'client_id')
  if (!clientId) return refuseUntrusted(response, 'client_id is required.')
  const client = await findClient(clientId)
  if (!client) {
    return refuseUntrusted(
      response,
      'Unknown client, or its metadata document could not be used.',
    )
  }
  let redirectUri = stringParam(params, 'redirect_uri')
  if (redirectUri !== undefined) {
    const requested = redirectUri
    if (
      !client.redirectUris.some((uri) => redirectUriMatches(requested, uri))
    ) {
      return refuseUntrusted(response, 'redirect_uri is not registered.')
    }
  } else if (client.redirectUris.length === 1) {
    redirectUri = client.redirectUris[0]!
  } else {
    return refuseUntrusted(response, 'redirect_uri is required.')
  }

  // Phase 2: the rest of the request; errors now go back to the client.
  const state = stringParam(params, 'state')
  const fail = (error: string, description: string) => {
    response.redirect(
      302,
      authorizationResponseUrl(redirectUri, {
        error,
        error_description: description,
        state: state && state.length <= MAX_STATE_LENGTH ? state : undefined,
      }),
    )
  }
  if (state !== undefined && state.length > MAX_STATE_LENGTH) {
    return fail('invalid_request', 'state is too long.')
  }
  if (stringParam(params, 'response_type') !== 'code') {
    return fail('unsupported_response_type', 'response_type must be code.')
  }
  const codeChallenge = stringParam(params, 'code_challenge')
  if (
    stringParam(params, 'code_challenge_method') !== 'S256' ||
    !codeChallenge ||
    !CODE_CHALLENGE_PATTERN.test(codeChallenge)
  ) {
    return fail('invalid_request', 'A PKCE S256 code_challenge is required.')
  }
  const rawScope = stringParam(params, 'scope')
  const requestedScopes = rawScope
    ? parseScopes(
        rawScope.split(' ').filter((scope) => scope !== 'offline_access'),
      )
    : [...defaultScopes]
  if (!requestedScopes) return fail('invalid_scope', 'Unknown scope requested.')
  const scopes =
    requestedScopes.length > 0 ? requestedScopes : [...defaultScopes]
  const resource = stringParam(params, 'resource')
  if (
    resource !== undefined &&
    resource.replace(/#.*$/, '').replace(/\/$/, '') !== mcpResourceUrl
  ) {
    return fail('invalid_target', 'resource must be this server’s MCP URL.')
  }

  const id = await createAuthorizationRequest({
    clientId: client.id,
    redirectUri,
    scopes,
    state,
    codeChallenge,
    resource: mcpResourceUrl,
  })
  logger.info('oauth authorization requested', { clientKind: client.kind })
  response.redirect(302, consentPageUrl(id))
}

oauthRouter.get(OAUTH_PATHS.authorize, canonicalOnly, authorize)
oauthRouter.post(OAUTH_PATHS.authorize, canonicalOnly, authorize)

oauthRouter.use(
  OAUTH_PATHS.token,
  canonicalOnly,
  tokenHandler({
    provider: oauthProvider,
    rateLimit: { windowMs: 15 * 60_000, max: TOKEN_REQUESTS_PER_IP },
  }),
)
oauthRouter.use(
  OAUTH_PATHS.register,
  canonicalOnly,
  clientRegistrationHandler({
    clientsStore: oauthProvider.clientsStore,
    // Public clients only: no secret is issued, whatever a registration asks for.
    clientSecretExpirySeconds: 0,
    rateLimit: { windowMs: 60 * 60_000, max: REGISTRATIONS_PER_IP },
  }),
)
oauthRouter.use(
  OAUTH_PATHS.revoke,
  canonicalOnly,
  revocationHandler({ provider: oauthProvider }),
)
