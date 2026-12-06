/**
 * The OAuth 2.0 authorization server: authorization codes with PKCE, access
 * tokens, rotating refresh tokens and grants (RFC 6749, RFC 7636, RFC 7009).
 *
 * Invariants:
 * - Only SHA-256 hashes of codes and tokens are stored, as with sessions.
 * - A code is single use and bound to its client, redirect URI and challenge.
 * - Refreshing rotates the pair. Presenting a refresh token that was already
 *   rotated means it leaked or a client misbehaved, so the whole grant is revoked.
 * - A grant unused for REFRESH_TOKEN_TTL_MS expires with its last refresh token.
 *
 * See docs/home-assistant-integration.md.
 */
import crypto from 'node:crypto'
import { prisma } from '../prisma.js'
import { hashSecret } from '../auth-session.js'
import { logger } from '../logger.js'
import { findOAuthClient, resolveScope } from './clients.js'

const CODE_TTL_MS = 5 * 60 * 1000
const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000
const REFRESH_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000
const LAST_USED_REFRESH_MS = 5 * 60 * 1000
/** RFC 7636 section 4.1: 43 to 128 unreserved characters. */
const CODE_VERIFIER_PATTERN = /^[A-Za-z0-9\-._~]{43,128}$/

/**
 * An OAuth error the token endpoint reports as `{ error, error_description }`.
 * `error` is one of RFC 6749 section 5.2's codes.
 */
export class OAuthError extends Error {
  constructor(
    readonly error:
      | 'invalid_request'
      | 'invalid_client'
      | 'invalid_grant'
      | 'invalid_scope'
      | 'unsupported_grant_type',
    readonly description: string,
  ) {
    super(description)
  }
}

export interface TokenResponse {
  access_token: string
  token_type: 'Bearer'
  expires_in: number
  refresh_token: string
  scope: string
}

/** Who an access token acts for. */
export interface AccessTokenOwner {
  userId: string
  grantId: string
  clientId: string
  scope: string
}

function newSecret(): string {
  return crypto.randomBytes(32).toString('base64url')
}

/** The S256 challenge for a verifier (RFC 7636 section 4.2). */
export function s256Challenge(verifier: string): string {
  return crypto.createHash('sha256').update(verifier).digest('base64url')
}

/**
 * Check an authorize request against the built-in clients.
 *
 * @returns The client's display name and the scope that would be granted.
 * @throws OAuthError when the client, redirect URI, scope or PKCE method is not acceptable.
 *   The consent page must not redirect on these: the redirect itself is untrusted.
 */
export function validateAuthorizeRequest(input: {
  clientId: string
  redirectUri: string
  scope?: string
  codeChallengeMethod: string
}): { clientName: string; scope: string } {
  const client = findOAuthClient(input.clientId)
  if (!client) throw new OAuthError('invalid_client', 'Unknown client.')
  if (!client.redirectUris.includes(input.redirectUri)) {
    throw new OAuthError('invalid_request', 'Redirect URI not allowed.')
  }
  if (input.codeChallengeMethod !== 'S256') {
    throw new OAuthError('invalid_request', 'PKCE with S256 is required.')
  }
  const scope = resolveScope(client, input.scope)
  if (!scope) throw new OAuthError('invalid_scope', 'Scope not allowed.')
  return { clientName: client.name, scope }
}

/**
 * Issue an authorization code after the signed-in user approved the request.
 *
 * @returns The redirect URL carrying `code` and the client's `state`.
 */
export async function approveAuthorization(
  userId: string,
  input: {
    clientId: string
    redirectUri: string
    scope?: string
    state?: string
    codeChallenge: string
    codeChallengeMethod: string
  },
): Promise<string> {
  const { scope } = validateAuthorizeRequest(input)
  const code = newSecret()
  await prisma.oAuthAuthorizationCode.create({
    data: {
      codeHash: hashSecret(code),
      userId,
      clientId: input.clientId,
      scope,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      expiresAt: new Date(Date.now() + CODE_TTL_MS),
    },
  })

  const redirect = new URL(input.redirectUri)
  redirect.searchParams.set('code', code)
  if (input.state !== undefined) redirect.searchParams.set('state', input.state)
  return redirect.toString()
}

/**
 * Exchange an authorization code for the first token pair, creating the grant.
 *
 * @throws OAuthError `invalid_grant` for an unknown, expired, reused or mismatched code.
 */
export async function exchangeAuthorizationCode(input: {
  code: string
  clientId: string
  redirectUri: string
  codeVerifier: string
}): Promise<TokenResponse> {
  if (!CODE_VERIFIER_PATTERN.test(input.codeVerifier)) {
    throw new OAuthError('invalid_request', 'Invalid code_verifier.')
  }

  // Claim the code atomically so two concurrent exchanges cannot both succeed.
  const codeHash = hashSecret(input.code)
  const now = new Date()
  const claimed = await prisma.oAuthAuthorizationCode.updateMany({
    where: { codeHash, consumedAt: null, expiresAt: { gt: now } },
    data: { consumedAt: now },
  })
  const row = await prisma.oAuthAuthorizationCode.findUnique({
    where: { codeHash },
  })
  if (claimed.count === 0 || !row) {
    throw new OAuthError('invalid_grant', 'Invalid authorization code.')
  }

  // Every binding must match what the code was issued for.
  if (
    row.clientId !== input.clientId ||
    row.redirectUri !== input.redirectUri ||
    s256Challenge(input.codeVerifier) !== row.codeChallenge
  ) {
    throw new OAuthError('invalid_grant', 'Invalid authorization code.')
  }

  const grant = await prisma.oAuthGrant.create({
    data: {
      userId: row.userId,
      clientId: row.clientId,
      scope: row.scope,
      lastUsedAt: now,
    },
  })
  return issueTokens(grant.id, grant.scope)
}

/**
 * Rotate a refresh token into a new pair.
 *
 * @throws OAuthError `invalid_grant` when the token is unknown, expired, revoked
 *   or already rotated; reuse also revokes the grant.
 */
export async function refreshTokens(input: {
  refreshToken: string
  clientId: string
}): Promise<TokenResponse> {
  const token = await prisma.oAuthToken.findUnique({
    where: { refreshTokenHash: hashSecret(input.refreshToken) },
    include: { grant: true },
  })
  const now = new Date()
  if (
    !token ||
    token.grant.clientId !== input.clientId ||
    token.grant.revokedAt ||
    token.refreshExpiresAt <= now
  ) {
    throw new OAuthError('invalid_grant', 'Invalid refresh token.')
  }

  const claimed = await prisma.oAuthToken.updateMany({
    where: { id: token.id, rotatedAt: null },
    data: { rotatedAt: now },
  })
  if (claimed.count === 0) {
    logger.warn('oauth refresh token reused; revoking grant', {
      grantId: token.grantId,
    })
    await revokeGrantById(token.grantId)
    throw new OAuthError('invalid_grant', 'Invalid refresh token.')
  }

  await prisma.oAuthGrant.update({
    where: { id: token.grantId },
    data: { lastUsedAt: now },
  })
  return issueTokens(token.grantId, token.grant.scope)
}

async function issueTokens(
  grantId: string,
  scope: string,
): Promise<TokenResponse> {
  const accessToken = newSecret()
  const refreshToken = newSecret()
  const now = Date.now()
  await prisma.oAuthToken.create({
    data: {
      grantId,
      accessTokenHash: hashSecret(accessToken),
      refreshTokenHash: hashSecret(refreshToken),
      accessExpiresAt: new Date(now + ACCESS_TOKEN_TTL_MS),
      refreshExpiresAt: new Date(now + REFRESH_TOKEN_TTL_MS),
    },
  })
  return {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
    refresh_token: refreshToken,
    scope,
  }
}

/**
 * Resolve a bearer access token, or null when it is unknown, expired or its
 * grant was revoked. Records the grant's last use, throttled.
 */
export async function resolveAccessToken(
  accessToken: string,
): Promise<AccessTokenOwner | null> {
  const token = await prisma.oAuthToken.findUnique({
    where: { accessTokenHash: hashSecret(accessToken) },
    include: { grant: true },
  })
  if (
    !token ||
    token.grant.revokedAt ||
    token.accessExpiresAt.getTime() <= Date.now()
  ) {
    return null
  }

  const lastUsed = token.grant.lastUsedAt?.getTime() ?? 0
  if (Date.now() - lastUsed >= LAST_USED_REFRESH_MS) {
    await prisma.oAuthGrant.update({
      where: { id: token.grantId },
      data: { lastUsedAt: new Date() },
    })
  }
  return {
    userId: token.grant.userId,
    grantId: token.grantId,
    clientId: token.grant.clientId,
    scope: token.grant.scope,
  }
}

/** Grant revocation listeners, so open event streams close with their grant. */
const revocationListeners = new Set<(grantId: string) => void>()

/** Run `listener` with each grant id as it is revoked. Returns an unsubscribe. */
export function onGrantRevoked(
  listener: (grantId: string) => void,
): () => void {
  revocationListeners.add(listener)
  return () => revocationListeners.delete(listener)
}

async function revokeGrantById(grantId: string): Promise<void> {
  await prisma.oAuthGrant.updateMany({
    where: { id: grantId, revokedAt: null },
    data: { revokedAt: new Date() },
  })
  for (const listener of revocationListeners) listener(grantId)
}

/**
 * Revoke the grant a token belongs to (RFC 7009). Unknown tokens are ignored,
 * as the RFC requires, so the endpoint reveals nothing.
 */
export async function revokeByToken(
  token: string,
  clientId: string,
): Promise<void> {
  const hash = hashSecret(token)
  const row = await prisma.oAuthToken.findFirst({
    where: { OR: [{ accessTokenHash: hash }, { refreshTokenHash: hash }] },
    include: { grant: true },
  })
  if (!row || row.grant.clientId !== clientId) return
  await revokeGrantById(row.grantId)
}

/** Revoke one of the user's own grants, from Settings. Returns whether it existed. */
export async function revokeUserGrant(
  userId: string,
  grantId: string,
): Promise<boolean> {
  const grant = await prisma.oAuthGrant.findFirst({
    where: { id: grantId, userId, revokedAt: null },
  })
  if (!grant) return false
  await revokeGrantById(grant.id)
  return true
}

/** The user's live grants, newest first, for Settings > Connected apps. */
export async function listUserGrants(userId: string) {
  const grants = await prisma.oAuthGrant.findMany({
    where: {
      userId,
      revokedAt: null,
      tokens: { some: { refreshExpiresAt: { gt: new Date() } } },
    },
    orderBy: { createdAt: 'desc' },
  })
  return grants.map((grant) => ({
    id: grant.id,
    clientId: grant.clientId,
    clientName: findOAuthClient(grant.clientId)?.name ?? grant.clientId,
    createdAt: grant.createdAt.toISOString(),
    lastUsedAt: grant.lastUsedAt?.toISOString() ?? null,
  }))
}

/**
 * Delete expired codes, rotated or expired token pairs past their refresh
 * lifetime, and grants that are revoked or have no live token left.
 *
 * @param now The current time; a parameter so tests can fix it.
 * @returns How many rows were deleted, in total.
 */
export async function pruneOAuth(now: Date = new Date()): Promise<number> {
  const codes = await prisma.oAuthAuthorizationCode.deleteMany({
    where: { expiresAt: { lt: now } },
  })
  const tokens = await prisma.oAuthToken.deleteMany({
    where: {
      OR: [
        { refreshExpiresAt: { lt: now } },
        // A rotated pair is kept until its access token expires, which is also
        // how long reuse of its refresh token is detected and revokes the grant;
        // after that a replayed token is simply unknown, and still rejected.
        { rotatedAt: { not: null }, accessExpiresAt: { lt: now } },
      ],
    },
  })
  const grants = await prisma.oAuthGrant.deleteMany({
    where: {
      OR: [{ revokedAt: { not: null } }, { tokens: { none: {} } }],
      // Keep a fresh grant whose first exchange is still being written.
      createdAt: { lt: new Date(now.getTime() - CODE_TTL_MS) },
    },
  })
  return codes.count + tokens.count + grants.count
}
