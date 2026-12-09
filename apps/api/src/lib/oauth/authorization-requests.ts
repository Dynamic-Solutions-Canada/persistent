/**
 * Pending authorization requests and the user's decision on them.
 *
 * /oauth/authorize validates an assistant's request and stores it here under a
 * random id; the browser is then sent to the consent page with only that id. The
 * redirect URI, state and PKCE challenge never pass through the page, so it
 * cannot be turned into an open redirect. Approving mints a single-use code and
 * returns the URL to send the browser back to, carrying `code`, `state` and
 * `iss` (RFC 9207); denying returns `error=access_denied` the same way.
 */
import type { AgentScope, ConsentRequest } from '@persistent/shared'
import { prisma } from '../prisma.js'
import { hashSecret } from '../auth-session.js'
import { notFound } from '../http-error.js'
import { logger } from '../logger.js'
import {
  AUTHORIZATION_CODE_TTL_MS,
  AUTHORIZATION_REQUEST_TTL_MS,
  issuer,
  parseScopes,
} from './config.js'
import { findClient } from './clients.js'
import { upsertGrant } from './grants.js'
import { newSecret } from './tokens.js'

/** A request /oauth/authorize has fully validated. */
export interface ValidatedAuthorization {
  clientId: string
  redirectUri: string
  scopes: AgentScope[]
  state: string | undefined
  codeChallenge: string
  resource: string
}

/**
 * The URL that answers an authorization request: the client's redirect URI with
 * the given parameters plus `iss`, keeping any query the URI already had.
 */
export function authorizationResponseUrl(
  redirectUri: string,
  params: Record<string, string | undefined>,
): string {
  const url = new URL(redirectUri)
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, value)
  }
  url.searchParams.set('iss', issuer)
  return url.href
}

/** Store a validated request and return the id the consent page will carry. */
export async function createAuthorizationRequest(
  request: ValidatedAuthorization,
): Promise<string> {
  const id = newSecret()
  await prisma.oAuthAuthorizationRequest.create({
    data: {
      id,
      clientId: request.clientId,
      redirectUri: request.redirectUri,
      scopes: request.scopes,
      state: request.state ?? null,
      codeChallenge: request.codeChallenge,
      resource: request.resource,
      expiresAt: new Date(Date.now() + AUTHORIZATION_REQUEST_TTL_MS),
    },
  })
  return id
}

/** A live (unexpired) pending request with its client, or 404. */
async function liveRequest(id: string) {
  const request = await prisma.oAuthAuthorizationRequest.findUnique({
    where: { id },
  })
  if (!request || request.expiresAt.getTime() <= Date.now()) {
    throw notFound(
      'This connection request has expired. Start connecting again from your assistant.',
    )
  }
  const client = await findClient(request.clientId)
  if (!client) {
    throw notFound(
      'This connection request has expired. Start connecting again from your assistant.',
    )
  }
  return { request, client }
}

/** What the consent page shows for a pending request. */
export async function consentRequest(id: string): Promise<ConsentRequest> {
  const { request, client } = await liveRequest(id)
  return {
    id: request.id,
    clientName: client.name,
    clientUri: client.clientUri,
    redirectHost: new URL(request.redirectUri).host,
    scopes: parseScopes(request.scopes) ?? [],
    expiresAt: request.expiresAt.toISOString(),
  }
}

/**
 * Approve a pending request for the signed-in user: create or widen their grant
 * for this client, mint a single-use code, and consume the request.
 *
 * @returns The URL to send the browser back to the assistant.
 */
export async function approveAuthorizationRequest(
  userId: string,
  id: string,
): Promise<string> {
  const { request, client } = await liveRequest(id)

  // Consume first, so a double submit cannot mint two codes.
  const consumed = await prisma.oAuthAuthorizationRequest.deleteMany({
    where: { id: request.id },
  })
  if (consumed.count === 0) {
    throw notFound(
      'This connection request has expired. Start connecting again from your assistant.',
    )
  }

  const scopes = parseScopes(request.scopes) ?? []
  const grant = await upsertGrant(userId, client, scopes)
  const code = newSecret()
  await prisma.oAuthAuthorizationCode.create({
    data: {
      codeHash: hashSecret(code),
      grantId: grant.id,
      redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge,
      resource: request.resource,
      scopes,
      expiresAt: new Date(Date.now() + AUTHORIZATION_CODE_TTL_MS),
    },
  })
  logger.info('oauth request approved', { userId, grantId: grant.id })
  return authorizationResponseUrl(request.redirectUri, {
    code,
    state: request.state ?? undefined,
  })
}

/**
 * Deny a pending request: consume it and return the URL that tells the
 * assistant `access_denied`.
 */
export async function denyAuthorizationRequest(id: string): Promise<string> {
  const { request } = await liveRequest(id)
  await prisma.oAuthAuthorizationRequest.deleteMany({
    where: { id: request.id },
  })
  return authorizationResponseUrl(request.redirectUri, {
    error: 'access_denied',
    error_description: 'The user did not allow access.',
    state: request.state ?? undefined,
  })
}
