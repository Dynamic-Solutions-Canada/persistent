/**
 * Fixed addresses and lifetimes for agent access (OAuth + MCP).
 *
 * Everything is anchored to one canonical public origin, `publicAppUrl` (the
 * first CLIENT_ORIGIN): it is the OAuth issuer, and `<origin>/mcp` is the MCP
 * resource every token is bound to. Older hosts that still serve the app (the
 * pre-move domain) answer 404 for these paths, so a token can never be minted
 * for one address and presented at another. See docs/agent-access-architecture.md.
 */
import type { Request } from 'express'
import { agentScopes, type AgentScope } from '@persistent/shared'
import { isProduction, publicAppUrl } from '../env.js'
import { isRequestFor } from '../session-move.js'

/** The OAuth issuer: the canonical origin, no path and no trailing slash. */
export const issuer = publicAppUrl

/** The MCP endpoint path, and the canonical resource URI tokens are bound to. */
export const MCP_PATH = '/mcp'
export const mcpResourceUrl = `${publicAppUrl}${MCP_PATH}`

/** RFC 9728 protected-resource metadata, at the endpoint-path and root forms. */
export const PROTECTED_RESOURCE_PATHS = [
  `/.well-known/oauth-protected-resource${MCP_PATH}`,
  '/.well-known/oauth-protected-resource',
] as const
export const protectedResourceMetadataUrl = `${publicAppUrl}${PROTECTED_RESOURCE_PATHS[0]}`

/** RFC 8414 authorization-server metadata (issuer has no path, so one URL). */
export const AUTHORIZATION_SERVER_METADATA_PATH =
  '/.well-known/oauth-authorization-server'

/** OAuth endpoint paths, all under `/oauth`. */
export const OAUTH_PATHS = {
  authorize: '/oauth/authorize',
  token: '/oauth/token',
  register: '/oauth/register',
  revoke: '/oauth/revoke',
} as const

/** Where the browser goes to sign in and approve a pending request. */
export function consentPageUrl(requestId: string): string {
  return `${publicAppUrl}/connect/${encodeURIComponent(requestId)}`
}

/** Scopes a token may carry, and what a request with no `scope` receives. */
export const supportedScopes: readonly AgentScope[] = agentScopes
export const defaultScopes: readonly AgentScope[] = agentScopes

/** Narrow a scope list to the supported set, or null when any is unknown. */
export function parseScopes(raw: readonly string[]): AgentScope[] | null {
  const scopes: AgentScope[] = []
  for (const value of raw) {
    if (!value) continue
    if (!(supportedScopes as readonly string[]).includes(value)) return null
    if (!scopes.includes(value as AgentScope)) scopes.push(value as AgentScope)
  }
  return scopes
}

/** Lifetimes, in milliseconds. */
export const AUTHORIZATION_REQUEST_TTL_MS = 10 * 60 * 1000
export const AUTHORIZATION_CODE_TTL_MS = 60 * 1000
export const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000
/** Refresh tokens expire after this long unused; each use rotates and renews them. */
export const REFRESH_TOKEN_IDLE_MS = 60 * 24 * 60 * 60 * 1000
/**
 * A rotated refresh token presented again within this window is treated as two
 * overlapping refreshes from one client (Claude refreshes both proactively and on
 * 401), not as theft, so it is refused without revoking the grant.
 */
export const REFRESH_REUSE_GRACE_MS = 30 * 1000
/** A registered client never used to complete a grant is deleted after this. */
export const UNUSED_CLIENT_TTL_MS = 7 * 24 * 60 * 60 * 1000

/**
 * Whether this request reached the API under the canonical origin. Outside
 * production every host is accepted, because the dev proxy rewrites Host.
 */
export function isCanonicalRequest(request: Request): boolean {
  if (!isProduction) return true
  return isRequestFor(request.get('host'), publicAppUrl)
}
