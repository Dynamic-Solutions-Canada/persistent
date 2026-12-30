/**
 * Token issuing and checking for agent access: the MCP SDK's
 * `OAuthServerProvider`, backed by hashed rows in `OAuthAuthorizationCode` and
 * `OAuthToken`. The SDK's token handler parses the form body, authenticates the
 * (public) client and checks PKCE against `challengeForAuthorizationCode`; this
 * module owns everything after that.
 *
 * Invariants:
 * - Secrets are random and stored only as SHA-256 hashes, like sessions.
 * - Every token's audience is the canonical MCP URL; nothing else is issued.
 * - A code is single use. Replaying it revokes every token it produced.
 * - Refresh tokens rotate on every use. Presenting a rotated one after the short
 *   grace window revokes the whole grant (the token was copied).
 */
import crypto from 'node:crypto'
import type { Response } from 'express'
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from '@modelcontextprotocol/sdk/server/auth/provider.js'
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js'
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js'
import {
  InvalidGrantError,
  InvalidScopeError,
  InvalidTargetError,
  InvalidTokenError,
  ServerError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js'
import type { AgentScope } from '@persistent/shared'
import { prisma } from '../prisma.js'
import { hashSecret } from '../auth-session.js'
import { logger } from '../logger.js'
import { allowsMedicationReminders } from '../mcp/medication-policy.js'
import { clientsStore } from './clients.js'
import {
  ACCESS_TOKEN_TTL_MS,
  mcpResourceUrl,
  parseScopes,
  REFRESH_REUSE_GRACE_MS,
  REFRESH_TOKEN_IDLE_MS,
} from './config.js'
import { revokeGrantTokens } from './grants.js'

/** How often a grant's `lastUsedAt` is rewritten while it is in use. */
const LAST_USED_REFRESH_MS = 5 * 60 * 1000

/** A new random secret, URL-safe. */
export function newSecret(): string {
  return crypto.randomBytes(32).toString('base64url')
}

/** Who a verified access token acts for; carried in `AuthInfo.extra`. */
export interface AgentPrincipal {
  userId: string
  grantId: string
  clientName: string
  /** Whether this assistant may see and set medication reminders. */
  medicationReminders: boolean
}

/** Read the principal the bearer middleware attached, or null. */
export function agentPrincipal(
  auth: AuthInfo | undefined,
): AgentPrincipal | null {
  const extra = auth?.extra as Partial<AgentPrincipal> | undefined
  if (!extra?.userId || !extra.grantId || !extra.clientName) return null
  return {
    userId: extra.userId,
    grantId: extra.grantId,
    clientName: extra.clientName,
    // Anything but an explicit yes hides them.
    medicationReminders: extra.medicationReminders === true,
  }
}

/**
 * The requested resource must be the canonical MCP URL. An absent one is bound to
 * it anyway: some clients omit it, and there is only one resource here.
 */
function checkResource(resource: URL | undefined): void {
  if (!resource) return
  const value = resource.href.replace(/#.*$/, '').replace(/\/$/, '')
  if (value !== mcpResourceUrl) {
    throw new InvalidTargetError('resource must be this server’s MCP URL.')
  }
}

/** Mint an access token and a refresh token for a grant. */
async function issueTokens(
  grantId: string,
  scopes: readonly AgentScope[],
  codeId: string | null,
): Promise<OAuthTokens> {
  const access = newSecret()
  const refresh = newSecret()
  const now = Date.now()
  await prisma.oAuthToken.createMany({
    data: [
      {
        kind: 'ACCESS',
        tokenHash: hashSecret(access),
        grantId,
        codeId,
        scopes: [...scopes],
        resource: mcpResourceUrl,
        expiresAt: new Date(now + ACCESS_TOKEN_TTL_MS),
      },
      {
        kind: 'REFRESH',
        tokenHash: hashSecret(refresh),
        grantId,
        codeId,
        scopes: [...scopes],
        resource: mcpResourceUrl,
        expiresAt: new Date(now + REFRESH_TOKEN_IDLE_MS),
      },
    ],
  })
  return {
    access_token: access,
    token_type: 'Bearer',
    expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
    refresh_token: refresh,
    scope: scopes.join(' '),
  }
}

/** The stored code for a presented code string, or null. */
function findCode(code: string) {
  return prisma.oAuthAuthorizationCode.findUnique({
    where: { codeHash: hashSecret(code) },
    include: { grant: true },
  })
}

/**
 * Exchange a single-use authorization code. PKCE was already checked by the SDK
 * handler; this checks the code is fresh, unused, for this client, redirect URI
 * and resource, and that the grant is still live.
 */
async function exchangeAuthorizationCode(
  client: OAuthClientInformationFull,
  code: string,
  _codeVerifier?: string,
  redirectUri?: string,
  resource?: URL,
): Promise<OAuthTokens> {
  const row = await findCode(code)
  if (!row || row.grant.clientId !== client.client_id) {
    throw new InvalidGrantError('Invalid authorization code.')
  }

  // Claim the code atomically so two concurrent exchanges cannot both succeed.
  const claimed = await prisma.oAuthAuthorizationCode.updateMany({
    where: { id: row.id, consumedAt: null },
    data: { consumedAt: new Date() },
  })
  if (claimed.count === 0) {
    // A replayed code: assume it leaked and revoke what it produced.
    await prisma.oAuthToken.updateMany({
      where: { codeId: row.id, revokedAt: null },
      data: { revokedAt: new Date() },
    })
    logger.warn('oauth code replayed', { grantId: row.grantId })
    throw new InvalidGrantError('Authorization code has already been used.')
  }

  if (row.expiresAt.getTime() <= Date.now()) {
    throw new InvalidGrantError('Authorization code has expired.')
  }
  if (redirectUri !== undefined && redirectUri !== row.redirectUri) {
    throw new InvalidGrantError(
      'redirect_uri does not match the authorization.',
    )
  }
  checkResource(resource)
  if (row.grant.revokedAt) {
    throw new InvalidGrantError('This connection was removed.')
  }

  const scopes = parseScopes(row.scopes) ?? []
  return issueTokens(row.grantId, scopes, row.id)
}

/**
 * Exchange a refresh token for a new pair, rotating it. A narrower `scope` may be
 * requested; a wider one is refused.
 */
async function exchangeRefreshToken(
  client: OAuthClientInformationFull,
  refreshToken: string,
  requestedScopes?: string[],
  resource?: URL,
): Promise<OAuthTokens> {
  const row = await prisma.oAuthToken.findUnique({
    where: { tokenHash: hashSecret(refreshToken) },
    include: { grant: true },
  })
  if (
    !row ||
    row.kind !== 'REFRESH' ||
    row.grant.clientId !== client.client_id
  ) {
    throw new InvalidGrantError('Invalid refresh token.')
  }
  if (row.grant.revokedAt) {
    throw new InvalidGrantError('This connection was removed.')
  }
  if (row.expiresAt.getTime() <= Date.now()) {
    throw new InvalidGrantError('Refresh token has expired.')
  }
  checkResource(resource)

  if (row.revokedAt) {
    await handleRotatedRefreshReuse(row.grantId, row.revokedAt)
    throw new InvalidGrantError('Refresh token has already been used.')
  }

  // Scopes may narrow, never widen.
  let scopes = parseScopes(row.scopes) ?? []
  if (requestedScopes && requestedScopes.length > 0) {
    const narrowed = parseScopes(requestedScopes)
    if (!narrowed || !narrowed.every((scope) => scopes.includes(scope))) {
      throw new InvalidScopeError('Requested scope exceeds the original grant.')
    }
    scopes = narrowed
  }

  // Rotate: claim the old token so a concurrent refresh cannot also use it.
  const claimed = await prisma.oAuthToken.updateMany({
    where: { id: row.id, revokedAt: null },
    data: { revokedAt: new Date() },
  })
  if (claimed.count === 0) {
    throw new InvalidGrantError('Refresh token has already been used.')
  }
  return issueTokens(row.grantId, scopes, row.codeId)
}

/**
 * A rotated refresh token came back. Within the grace window that is two
 * overlapping refreshes from one client; after it, someone kept a copy, so the
 * whole grant is revoked and the user must reconnect.
 */
async function handleRotatedRefreshReuse(
  grantId: string,
  rotatedAt: Date,
): Promise<void> {
  if (Date.now() - rotatedAt.getTime() <= REFRESH_REUSE_GRACE_MS) return
  await prisma.oAuthGrant.updateMany({
    where: { id: grantId, revokedAt: null },
    data: { revokedAt: new Date() },
  })
  await revokeGrantTokens(grantId)
  logger.warn('oauth refresh token reused; grant revoked', { grantId })
}

/**
 * Check a bearer token presented to /mcp. Unknown, expired and revoked tokens,
 * and tokens of a removed connection, are all `invalid_token` (401).
 */
async function verifyAccessToken(token: string): Promise<AuthInfo> {
  const row = await prisma.oAuthToken.findUnique({
    where: { tokenHash: hashSecret(token) },
    include: { grant: { include: { client: true } } },
  })
  const now = Date.now()
  if (
    !row ||
    row.kind !== 'ACCESS' ||
    row.revokedAt ||
    row.expiresAt.getTime() <= now ||
    row.grant.revokedAt
  ) {
    throw new InvalidTokenError('Invalid or expired access token.')
  }

  if (
    !row.grant.lastUsedAt ||
    now - row.grant.lastUsedAt.getTime() > LAST_USED_REFRESH_MS
  ) {
    await prisma.oAuthGrant.update({
      where: { id: row.grantId },
      data: { lastUsedAt: new Date(now) },
    })
  }

  const principal: AgentPrincipal = {
    userId: row.grant.userId,
    grantId: row.grantId,
    clientName: row.grant.clientName,
    medicationReminders: allowsMedicationReminders(row.grant.client),
  }
  return {
    token,
    clientId: row.grant.clientId,
    scopes: row.scopes,
    expiresAt: Math.floor(row.expiresAt.getTime() / 1000),
    resource: new URL(row.resource),
    extra: { ...principal },
  }
}

/**
 * RFC 7009 revocation by the client. Revoking either token ends every token of
 * that connection, which stays listed until the user removes it or reconnects.
 * Unknown tokens succeed silently, as the RFC requires.
 */
async function revokeToken(
  client: OAuthClientInformationFull,
  request: OAuthTokenRevocationRequest,
): Promise<void> {
  const row = await prisma.oAuthToken.findUnique({
    where: { tokenHash: hashSecret(request.token) },
    include: { grant: true },
  })
  if (!row || row.grant.clientId !== client.client_id) return
  await revokeGrantTokens(row.grantId)
}

/**
 * The PKCE challenge stored with a code, for the SDK's verifier check. An
 * unknown code is `invalid_grant`, before any verifier comparison.
 */
async function challengeForAuthorizationCode(
  client: OAuthClientInformationFull,
  code: string,
): Promise<string> {
  const row = await findCode(code)
  if (!row || row.grant.clientId !== client.client_id) {
    throw new InvalidGrantError('Invalid authorization code.')
  }
  return row.codeChallenge
}

/** The provider the SDK's token and revocation handlers call. */
export const oauthProvider: OAuthServerProvider = {
  get clientsStore() {
    return clientsStore
  },
  // Authorization runs through our own /oauth/authorize (routes/oauth.ts), which
  // adds the `iss` parameter and the consent page; the SDK never calls this.
  async authorize(
    _client: OAuthClientInformationFull,
    _params: AuthorizationParams,
    _response: Response,
  ): Promise<void> {
    throw new ServerError('Authorization is handled by /oauth/authorize.')
  },
  challengeForAuthorizationCode,
  exchangeAuthorizationCode,
  exchangeRefreshToken,
  verifyAccessToken,
  revokeToken,
}
