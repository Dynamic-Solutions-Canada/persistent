/**
 * Sharing with an existing account asks first (#35), re-sharing must preserve the
 * original inviter, and the registration/claim overlap still counts as accepting.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PrismaClient } from '../generated/prisma/client.js'
import type { Request, Response } from 'express'

process.env.DATABASE_URL ??= 'postgresql://localhost:5432/test'
const owner = { id: 'owner', email: 'owner@example.com', displayName: 'Owner' }
const current = { id: 'reminder', userId: owner.id, user: owner }
const grants = {
  findUnique: async () => null,
  count: async () => 0,
  findMany: async () => [
    { recipientId: 'actor' },
    { recipientId: 'recipient' },
  ],
  upsert: async (input: { create: { invitedById: string | null } }) => ({
    recipientId: 'recipient',
    invitedById: input.create.invitedById,
  }),
  create: async (input: { data: { invitedById: string | null } }) => ({
    recipientId: 'recipient',
    invitedById: input.data.invitedById,
  }),
}
const requests = {
  findUnique: async () => null,
  count: async () => 0,
  create: async (input: { data: { invitedById: string | null } }) => ({
    recipientId: 'recipient',
    invitedById: input.data.invitedById,
  }),
}
const invitations = {
  findUnique: async () => ({ invitedById: 'original-inviter' }),
  count: async () => 0,
  deleteMany: async () => ({ count: 1 }),
}
const testGlobal = globalThis as unknown as { prisma: PrismaClient }
const database = {
  $queryRaw: async () => [{ id: current.id }],
  reminder: { findFirst: async () => current },
  user: {
    findFirst: async () => ({
      id: 'recipient',
      email: 'recipient@example.com',
      displayName: null,
    }),
    findUniqueOrThrow: async () => ({
      email: 'actor@example.com',
      displayName: 'Actor',
    }),
  },
  reminderShare: grants,
  reminderInvitation: invitations,
  shareRequest: requests,
  reminderAssignment: { findUnique: async () => null },
  shareRecipient: { upsert: async () => ({}) },
  pushSubscription: { findMany: async () => [] },
}
testGlobal.prisma = {
  ...database,
  $transaction: async (action: (transaction: unknown) => Promise<unknown>) =>
    action(database),
} as unknown as PrismaClient
const { sharesRouter } = await import('./shares.js')

interface Layer {
  route?: {
    path: string
    methods: Record<string, boolean>
    stack: { handle: (request: Request, response: Response) => Promise<void> }[]
  }
}

/** Invoke the actual HTTP boundary with only its database replaced. */
async function add(): Promise<void> {
  const route = (sharesRouter.stack as Layer[]).find(
    (layer) => layer.route?.path === '/:reminderId' && layer.route.methods.put,
  )
  assert.ok(route)
  await route.route!.stack[0]!.handle(
    {
      userId: 'actor',
      params: { reminderId: current.id },
      body: { email: 'recipient@example.com', permission: 'EDIT' },
    } as unknown as Request,
    { json: () => {} } as unknown as Response,
  )
}

test('a known account with a pending invitation keeps the original inviter', async (context) => {
  // Signing up from the invitation counts as accepting it, so this becomes a
  // share directly, attributed to whoever sent the invitation.
  const write = context.mock.method(grants, 'create')
  await add()
  assert.equal(
    write.mock.calls[0]?.arguments[0].data.invitedById,
    'original-inviter',
  )
})

test('an existing account without an invitation is asked, not granted', async (context) => {
  context.mock.method(invitations, 'findUnique', async () => null as never)
  const share = context.mock.method(grants, 'create')
  const upsert = context.mock.method(grants, 'upsert')
  const request = context.mock.method(requests, 'create')
  await add()
  assert.equal(share.mock.callCount(), 0)
  assert.equal(upsert.mock.callCount(), 0)
  assert.equal(request.mock.callCount(), 1)
  assert.equal(request.mock.calls[0]?.arguments[0].data.invitedById, 'actor')
})

test('re-adding an existing member changes nothing, so cannot take over removal authority', async (context) => {
  context.mock.method(
    grants,
    'findUnique',
    async () => ({ invitedById: 'original-inviter' }) as never,
  )
  const create = context.mock.method(grants, 'create')
  const upsert = context.mock.method(grants, 'upsert')
  const request = context.mock.method(requests, 'create')
  await add()
  assert.equal(create.mock.callCount(), 0)
  assert.equal(upsert.mock.callCount(), 0)
  assert.equal(request.mock.callCount(), 0)
})

test('claiming an existing pending slot does not consume another place at the member limit', async (context) => {
  context.mock.method(grants, 'count', async () => 20)
  const write = context.mock.method(grants, 'create')
  await add()
  assert.equal(write.mock.callCount(), 1)
})

test('a new request is refused at the member limit', async (context) => {
  context.mock.method(invitations, 'findUnique', async () => null as never)
  context.mock.method(grants, 'count', async () => 20)
  const request = context.mock.method(requests, 'create')
  await assert.rejects(add(), /up to 20 people/)
  assert.equal(request.mock.callCount(), 0)
})
