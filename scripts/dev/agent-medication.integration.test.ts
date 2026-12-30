/**
 * PostgreSQL test that medication reminders stay hidden from ChatGPT and only
 * from ChatGPT (docs/agent-access-architecture.md), run by
 * `npm run test:integration`. It needs DATABASE_URL to name a migrated,
 * disposable database whose name ends in `_test`; it creates a user and two
 * clients there and deletes them.
 *
 * Connections are written straight to the database, because
 * agent-access.integration.test.ts already covers signing in.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import type { AddressInfo } from 'node:net'

const ORIGIN = 'https://persistent-reminders.app'
const EMAIL = 'agent-medication@example.test'
const MEDICINE = 'Zebrafalin'

const CLIENTS = {
  chatgpt: {
    id: 'https://chatgpt.com/test/medication-client.json',
    name: 'ChatGPT',
    redirectUris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
  },
  claude: {
    id: 'https://claude.ai/test/medication-client.json',
    name: 'Claude',
    redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
  },
} as const

/** Refuse anything but a disposable `_test` database, with one connection. */
function configureTestDatabase(): void {
  const testUrl = process.env.DATABASE_URL
  assert.ok(
    testUrl,
    'Set DATABASE_URL to a migrated disposable database ending in _test.',
  )
  const url = new URL(testUrl)
  assert.match(
    url.pathname,
    /_test$/,
    'Refusing a database whose name does not end in _test.',
  )
  url.searchParams.set('connection_limit', '1')
  process.env.DATABASE_URL = url.href
  process.env.CLIENT_ORIGIN = ORIGIN
}

test('medication reminders are hidden from ChatGPT and from no other assistant', async () => {
  configureTestDatabase()
  const { prisma } = await import('../../apps/api/src/lib/prisma.js')
  const { hashSecret } = await import('../../apps/api/src/lib/auth-session.js')
  const { createApp } = await import('../../apps/api/src/app.js')
  const clientIds = Object.values(CLIENTS).map((client) => client.id)

  /** Remove everything this test creates, before and after it runs. */
  const cleanUp = async () => {
    await prisma.user.deleteMany({ where: { email: EMAIL } })
    await prisma.oAuthClient.deleteMany({ where: { id: { in: clientIds } } })
  }

  await cleanUp()
  const user = await prisma.user.create({
    data: { email: EMAIL, timeZone: 'America/Toronto' },
  })
  const server = createApp().listen(0)

  try {
    await new Promise<void>((resolve) => server.once('listening', resolve))
    const { port } = server.address() as AddressInfo

    /** Connect a client to the user's account; returns its access token. */
    const connect = async (client: (typeof CLIENTS)[keyof typeof CLIENTS]) => {
      const secret = crypto.randomBytes(32).toString('base64url')
      const scopes = ['reminders:read', 'reminders:write']
      await prisma.oAuthClient.create({
        data: {
          id: client.id,
          kind: 'METADATA_DOCUMENT',
          name: client.name,
          redirectUris: [...client.redirectUris],
          grants: {
            create: {
              userId: user.id,
              clientName: client.name,
              scopes,
              tokens: {
                create: {
                  kind: 'ACCESS',
                  tokenHash: hashSecret(secret),
                  scopes,
                  resource: `${ORIGIN}/mcp`,
                  expiresAt: new Date(Date.now() + 60 * 60_000),
                },
              },
            },
          },
        },
      })
      return secret
    }

    /** One JSON-RPC request to /mcp; returns the raw result as text. */
    const rpc = async (token: string, method: string, params: object) => {
      const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      })
      assert.equal(response.status, 200)
      return response.text()
    }
    const call = (token: string, name: string, args: object = {}) =>
      rpc(token, 'tools/call', { name, arguments: args })

    const chatgpt = await connect(CLIENTS.chatgpt)
    const claude = await connect(CLIENTS.claude)

    /** Every way to list reminders, with a filter that would match the medicine. */
    const lists: ReadonlyArray<readonly [string, object]> = [
      ['list_reminders', {}],
      ['list_reminders', { query: MEDICINE }],
      ['list_needs_attention', {}],
      ['list_upcoming', {}],
      ['search_history', {}],
      ['search_history', { query: MEDICINE }],
    ]

    // 1. With nothing to hide, no list claims to be incomplete.
    for (const [name, args] of lists) {
      assert.doesNotMatch(await call(chatgpt, name, args), /incomplete/, name)
    }

    // 2. A medication reminder that is nagging, coming up and in History, beside
    // a plain one that must stay visible.
    const hour = 60 * 60_000
    const medication = await prisma.reminder.create({
      data: {
        userId: user.id,
        title: `Take ${MEDICINE}`,
        type: 'MEDICATION',
        typeData: { medications: [{ name: MEDICINE, quantity: 2 }] },
        schedule: { kind: 'daily', timesOfDay: ['09:00'] },
        startDate: '2026-12-01',
        occurrences: {
          create: [
            {
              userId: user.id,
              scheduledFor: new Date(Date.now() - 48 * hour),
              status: 'ACKNOWLEDGED',
              acknowledgedAt: new Date(Date.now() - 47 * hour),
            },
            {
              userId: user.id,
              scheduledFor: new Date(Date.now() - hour),
              firedAt: new Date(Date.now() - hour),
              status: 'FIRED',
            },
            {
              userId: user.id,
              scheduledFor: new Date(Date.now() + hour),
              status: 'PENDING',
            },
          ],
        },
      },
      include: { occurrences: true },
    })
    await prisma.reminder.create({
      data: {
        userId: user.id,
        title: 'Water the plants',
        schedule: { kind: 'never', timesOfDay: [] },
        startDate: '2026-12-01',
      },
    })

    // 3. ChatGPT gets none of it and is told so; Claude gets all of it.
    for (const [name, args] of lists) {
      const label = `${name} ${JSON.stringify(args)}`
      const hidden = await call(chatgpt, name, args)
      assert.doesNotMatch(hidden, new RegExp(MEDICINE), label)
      assert.doesNotMatch(hidden, /medic/i, label)
      assert.match(hidden, /incomplete/, label)

      const full = await call(claude, name, args)
      assert.match(full, new RegExp(MEDICINE), label)
      assert.doesNotMatch(full, /incomplete/, label)
    }
    assert.match(await call(chatgpt, 'list_reminders'), /Water the plants/)

    // Hidden firings do not use up the upcoming feed's cap of 100: a plain firing
    // after more than that many medication ones is still listed.
    await prisma.reminderOccurrence.createMany({
      data: Array.from({ length: 110 }, (_, index) => ({
        userId: user.id,
        reminderId: medication.id,
        scheduledFor: new Date(Date.now() + 2 * hour + index * 60_000),
        status: 'PENDING' as const,
      })),
    })
    await prisma.reminder.create({
      data: {
        userId: user.id,
        title: 'Return the library books',
        schedule: { kind: 'once', timesOfDay: ['09:00'] },
        startDate: '2026-12-01',
        occurrences: {
          create: {
            userId: user.id,
            scheduledFor: new Date(Date.now() + 24 * hour),
            status: 'PENDING',
          },
        },
      },
    })
    assert.match(await call(chatgpt, 'list_upcoming'), /library books/)

    // 4. Knowing its ids does not help, and nothing changes.
    const firing = (status: string) =>
      medication.occurrences.find((entry) => entry.status === status)!.id
    const actions: ReadonlyArray<readonly [string, object]> = [
      ['get_reminder', { reminderId: medication.id }],
      [
        'update_reminder',
        {
          reminderId: medication.id,
          version: medication.updatedAt.toISOString(),
          type: 'NONE',
        },
      ],
      ['delete_reminder', { reminderId: medication.id }],
      ['check_item', { reminderId: medication.id, itemId: 'x' }],
      ['check_item', { occurrenceId: firing('FIRED'), itemId: 'x' }],
      ['complete_occurrence', { occurrenceId: firing('FIRED') }],
      ['snooze_occurrence', { occurrenceId: firing('FIRED'), minutes: 5 }],
      ['undo_complete', { occurrenceId: firing('ACKNOWLEDGED') }],
    ]
    for (const [name, args] of actions) {
      const refused = await call(chatgpt, name, args)
      assert.match(refused, /not available to this assistant/, name)
      assert.doesNotMatch(refused, new RegExp(MEDICINE), name)
    }
    const after = await prisma.reminder.findUniqueOrThrow({
      where: { id: medication.id },
      include: {
        occurrences: {
          where: { id: { in: medication.occurrences.map((o) => o.id) } },
        },
      },
    })
    assert.equal(after.type, 'MEDICATION')
    assert.deepEqual(
      after.occurrences.map((entry) => entry.status).sort(),
      medication.occurrences.map((entry) => entry.status).sort(),
    )

    // 5. ChatGPT is not offered the fields, in any tool or in the instructions.
    const handshake = {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    }
    assert.doesNotMatch(await rpc(chatgpt, 'tools/list', {}), /medic/i)
    assert.doesNotMatch(await rpc(chatgpt, 'initialize', handshake), /medic/i)
    assert.match(await rpc(claude, 'tools/list', {}), /"medications"/)
    assert.match(await rpc(claude, 'initialize', handshake), /medication names/)

    // 6. ChatGPT cannot create one; Claude still can.
    const newMedication = {
      title: 'Evening dose',
      type: 'MEDICATION',
      medications: [{ name: MEDICINE }],
      schedule: { kind: 'never' },
    }
    await call(chatgpt, 'create_reminder', newMedication)
    const { type: _type, ...untyped } = newMedication
    await call(chatgpt, 'create_reminder', { ...untyped, title: 'Untyped' })
    const byChatGpt = await prisma.reminder.findMany({
      where: { userId: user.id, createdByAgent: 'ChatGPT' },
    })
    assert.doesNotMatch(JSON.stringify(byChatGpt), new RegExp(MEDICINE))
    assert.ok(byChatGpt.every((reminder) => reminder.type === 'NONE'))

    await call(claude, 'create_reminder', newMedication)
    assert.equal(
      await prisma.reminder.count({
        where: { userId: user.id, createdByAgent: 'Claude' },
      }),
      1,
    )
  } finally {
    await new Promise((resolve) => server.close(resolve))
    await cleanUp()
    await prisma.$disconnect()
  }
})
