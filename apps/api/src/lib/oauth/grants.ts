/**
 * Grants: a user's approval of one AI assistant, shown in Settings as a
 * connected app. Disconnecting revokes the grant and every token under it at
 * once; the bearer check reads the grant on every request, so it takes effect
 * immediately. All queries are scoped to the signed-in user.
 */
import type { AgentScope, ConnectedApp } from '@persistent/shared'
import { prisma } from '../prisma.js'
import { broadcast } from '../realtime.js'
import { notFound } from '../http-error.js'
import { logger } from '../logger.js'
import { parseScopes } from './config.js'

/** Revoke every live token of a grant (the grant itself is left as it is). */
export async function revokeGrantTokens(grantId: string): Promise<void> {
  await prisma.oAuthToken.updateMany({
    where: { grantId, revokedAt: null },
    data: { revokedAt: new Date() },
  })
}

/**
 * The live grant for this user and client, created or widened to `scopes`.
 * Reconnecting an assistant reuses its row, so Settings lists it once.
 */
export async function upsertGrant(
  userId: string,
  client: { id: string; name: string },
  scopes: readonly AgentScope[],
): Promise<{ id: string }> {
  const existing = await prisma.oAuthGrant.findFirst({
    where: { userId, clientId: client.id, revokedAt: null },
  })
  if (existing) {
    const merged = [...new Set([...existing.scopes, ...scopes])]
    return prisma.oAuthGrant.update({
      where: { id: existing.id },
      data: { scopes: merged, clientName: client.name },
      select: { id: true },
    })
  }
  const created = await prisma.oAuthGrant.create({
    data: {
      userId,
      clientId: client.id,
      clientName: client.name,
      scopes: [...scopes],
    },
    select: { id: true },
  })
  logger.info('oauth grant created', { userId, grantId: created.id })
  broadcast(userId, { type: 'connectedApp.changed' })
  return created
}

/** The user's connected assistants, most recently connected first. */
export async function listConnectedApps(
  userId: string,
): Promise<ConnectedApp[]> {
  const grants = await prisma.oAuthGrant.findMany({
    where: { userId, revokedAt: null },
    include: { client: { select: { clientUri: true } } },
    orderBy: { createdAt: 'desc' },
  })
  return grants.map((grant) => ({
    id: grant.id,
    clientName: grant.clientName,
    clientUri: grant.client.clientUri,
    scopes: parseScopes(grant.scopes) ?? [],
    createdAt: grant.createdAt.toISOString(),
    lastUsedAt: grant.lastUsedAt?.toISOString() ?? null,
  }))
}

/**
 * Disconnect one of the user's assistants: revoke the grant and its tokens.
 *
 * @throws 404 when the grant is not this user's or is already removed.
 */
export async function disconnectApp(
  userId: string,
  grantId: string,
): Promise<void> {
  const revoked = await prisma.oAuthGrant.updateMany({
    where: { id: grantId, userId, revokedAt: null },
    data: { revokedAt: new Date() },
  })
  if (revoked.count === 0) throw notFound('Connected app not found.')
  await revokeGrantTokens(grantId)
  logger.info('oauth grant revoked by user', { userId, grantId })
  broadcast(userId, { type: 'connectedApp.changed' })
}
