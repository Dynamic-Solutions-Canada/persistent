/**
 * A device's push registration belongs to the sign-in that made it: registering records
 * the caller's live session, signing out deletes that session's registrations, and
 * delivery reaches only registrations whose session is still live. Without these, a phone
 * that signed out kept ringing for the account.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PrismaClient } from '../generated/prisma/client.js'
import type { Request, Response } from 'express'

process.env.DATABASE_URL ??= 'postgresql://localhost:5432/test'

const liveSession = { id: 'session-1' }
const sessions = {
  findFirst: async (_query: unknown): Promise<{ id: string } | null> =>
    liveSession,
  findUnique: async (_query: unknown) => ({
    id: liveSession.id,
    userId: 'user-1',
  }),
  updateMany: async (_query: unknown) => ({ count: 1 }),
}
const subscriptions = {
  upsert: async (_query: unknown) => ({}),
  count: async () => 1,
  deleteMany: async (_query: unknown) => ({ count: 1 }),
  findMany: async (_query: unknown) => [],
}
const database = { session: sessions, pushSubscription: subscriptions }
const testGlobal = globalThis as unknown as { prisma: PrismaClient }
testGlobal.prisma = {
  ...database,
  $transaction: async (action: (transaction: unknown) => Promise<unknown>) =>
    action(database),
} as unknown as PrismaClient

const { pushRouter } = await import('./push.js')
const { hashSecret, revokeSession } = await import('../lib/auth-session.js')
const { deliverableSubscriptions } =
  await import('../lib/delivery/subscriptions.js')

interface Layer {
  route?: {
    path: string
    methods: Record<string, boolean>
    stack: { handle: (request: Request, response: Response) => Promise<void> }[]
  }
}

/** Call the real `POST /subscriptions` handler as the signed-in user `user-1`. */
async function register(): Promise<void> {
  const route = (pushRouter.stack as Layer[]).find(
    (layer) =>
      layer.route?.path === '/subscriptions' && layer.route.methods.post,
  )
  assert.ok(route)
  const handlers = route.route!.stack
  await handlers[handlers.length - 1]!.handle(
    {
      userId: 'user-1',
      headers: { cookie: 'persistent_auth=secret-1' },
      body: { kind: 'FCM', token: 'device-token' },
    } as unknown as Request,
    {
      status: () => ({ json: () => {} }),
      json: () => {},
    } as unknown as Response,
  )
}

test('a registration records the session that made it', async (context) => {
  const upsert = context.mock.method(subscriptions, 'upsert')
  const lookup = context.mock.method(sessions, 'findFirst')
  await register()

  const { update, create } = upsert.mock.calls[0]!.arguments[0] as unknown as {
    update: { userId: string; sessionId: string }
    create: { userId: string; sessionId: string }
  }
  assert.deepEqual(
    { userId: update.userId, sessionId: update.sessionId },
    { userId: 'user-1', sessionId: liveSession.id },
  )
  assert.deepEqual(
    { userId: create.userId, sessionId: create.sessionId },
    { userId: 'user-1', sessionId: liveSession.id },
  )

  // The cookie names the session only within the caller's own account.
  const where = (
    lookup.mock.calls[0]!.arguments as unknown as [
      { where: { userId: string; secretHash: string; revokedAt: null } },
    ]
  )[0].where
  assert.equal(where.userId, 'user-1')
  assert.equal(where.secretHash, hashSecret('secret-1'))
  assert.equal(where.revokedAt, null)
})

test('a registration without a live session is refused', async (context) => {
  context.mock.method(sessions, 'findFirst', async () => null)
  const upsert = context.mock.method(subscriptions, 'upsert')
  await assert.rejects(register(), { statusCode: 401 })
  assert.equal(upsert.mock.callCount(), 0)
})

test("signing out deletes the session's registrations with the revocation", async (context) => {
  const revoke = context.mock.method(sessions, 'updateMany')
  const remove = context.mock.method(subscriptions, 'deleteMany')
  await revokeSession({
    headers: { cookie: 'persistent_auth=secret-1' },
  } as unknown as Request)

  const revoked = revoke.mock.calls[0]?.arguments[0] as { where: unknown }
  assert.deepEqual(revoked.where, { id: liveSession.id, revokedAt: null })
  assert.deepEqual(remove.mock.calls[0]?.arguments[0], {
    where: { userId: 'user-1', sessionId: liveSession.id },
  })
})

test('delivery reaches only registrations whose session is live, or that predate sessions', async (context) => {
  const find = context.mock.method(subscriptions, 'findMany')
  const now = new Date('2026-12-14T18:00:00Z')
  await deliverableSubscriptions('user-1', ['FCM'], now)

  const { where } = find.mock.calls[0]!.arguments[0] as unknown as {
    where: unknown
  }
  assert.deepEqual(where, {
    userId: 'user-1',
    kind: { in: ['FCM'] },
    OR: [
      { sessionId: null },
      { session: { revokedAt: null, expiresAt: { gt: now } } },
    ],
  })
})
