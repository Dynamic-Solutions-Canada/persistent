/**
 * Retention for agent-access rows: everything here is useless once it expires,
 * so it is deleted by the scheduler's hourly prune rather than kept.
 *
 * - Pending authorization requests and codes, once expired.
 * - Access and refresh tokens, once expired (a rotated refresh token is kept
 *   until then, for reuse detection).
 * - Registered clients that never completed a grant within a week, and cached
 *   metadata-document clients with no grant whose copy has been stale as long,
 *   so open registration cannot grow the table without bound.
 *
 * Grants are kept, revoked or not: they are what Settings and attribution name.
 */
import type { PrismaClient } from '../../generated/prisma/client.js'
import { UNUSED_CLIENT_TTL_MS } from './config.js'

/** How many rows of each kind one prune deleted. */
export interface OAuthPruneCounts {
  requests: number
  codes: number
  tokens: number
  clients: number
}

/**
 * Delete expired agent-access rows.
 *
 * @param client The Prisma client (only the OAuth delegates are used).
 * @param now The current time; a parameter so tests can fix it.
 */
export async function pruneExpiredOAuthRows(
  client: Pick<
    PrismaClient,
    | 'oAuthAuthorizationRequest'
    | 'oAuthAuthorizationCode'
    | 'oAuthToken'
    | 'oAuthClient'
  >,
  now: Date = new Date(),
): Promise<OAuthPruneCounts> {
  const requests = await client.oAuthAuthorizationRequest.deleteMany({
    where: { expiresAt: { lt: now } },
  })
  const codes = await client.oAuthAuthorizationCode.deleteMany({
    where: { expiresAt: { lt: now } },
  })
  const tokens = await client.oAuthToken.deleteMany({
    where: { expiresAt: { lt: now } },
  })
  const unusedBefore = new Date(now.getTime() - UNUSED_CLIENT_TTL_MS)
  const clients = await client.oAuthClient.deleteMany({
    where: {
      grants: { none: {} },
      OR: [
        { kind: 'REGISTERED', createdAt: { lt: unusedBefore } },
        // A metadata document anyone can point us at: drop the cached copy once it
        // has been stale for as long, unless a grant still names the client.
        {
          kind: 'METADATA_DOCUMENT',
          metadataExpiresAt: { lt: unusedBefore },
        },
      ],
    },
  })
  return {
    requests: requests.count,
    codes: codes.count,
    tokens: tokens.count,
    clients: clients.count,
  }
}
