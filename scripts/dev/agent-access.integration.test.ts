/**
 * PostgreSQL test of agent access (docs/agent-access-architecture.md), run by
 * `npm run test:integration`. It needs DATABASE_URL to name a migrated, disposable
 * database whose name ends in `_test`; it creates two users there and deletes them.
 *
 * It drives the real app as an AI assistant would: register a client, have the
 * signed-in user approve it, exchange the code with PKCE, call MCP tools and
 * refresh. It also checks the boundaries: a bearer token never
 * authenticates an /api route, a reminder shared with the user can be changed but
 * not deleted, a replayed code revokes what it issued, a reused refresh token after
 * the grace window revokes the whole connection, and a revoked connection is no
 * longer listed in Settings.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import type { AddressInfo } from 'node:net'

const testUrl = process.env.DATABASE_URL
const ORIGIN = 'https://persistent-reminders.app'
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback'

/** The parts of tool results this test reads. */
interface ToolData {
  created?: { id: string; createdByAgent: string | null }
  completed?: { status: string; completedByAgent: string | null }
  firings?: Array<{ reminderId: string; occurrenceId: string }>
  updated?: { access: string }
  deleted?: string
  reopened?: { status: string }
  firing?: {
    status: string
    checklist?: Array<{ id: string; checked: boolean }>
  }
  reminder?: {
    access: string
    canChange: boolean
    canDelete: boolean
    scheduleTimeZone: string
    version: string
    checklist?: Array<{ id: string; text: string }>
  }
}

/** Refuse anything but a disposable `_test` database, with one connection. */
function configureTestDatabase(): void {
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

test('an assistant connects, acts within its limits, and loses access when its tokens are misused', async () => {
  configureTestDatabase()
  const { prisma } = await import('../../apps/api/src/lib/prisma.js')
  const { createSession } =
    await import('../../apps/api/src/lib/auth-session.js')
  const { createApp } = await import('../../apps/api/src/app.js')
  const emails = ['agent-owner@example.test', 'agent-sharer@example.test']

  await prisma.user.deleteMany({ where: { email: { in: emails } } })
  const user = await prisma.user.create({
    data: { email: emails[0]!, timeZone: 'America/Toronto' },
  })
  const sharer = await prisma.user.create({
    data: { email: emails[1]!, timeZone: 'America/Vancouver' },
  })
  const session = await createSession(user.id)
  const server = createApp().listen(0)
  let clientId: string | undefined

  try {
    await new Promise<void>((resolve) => server.once('listening', resolve))
    const { port } = server.address() as AddressInfo
    const base = `http://127.0.0.1:${port}`
    const cookie = `persistent_auth=${session.secret}`

    /** A form POST to the token endpoint. */
    const token = (fields: Record<string, string>) =>
      fetch(`${base}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields).toString(),
      })

    /** One MCP tool call; returns the parsed JSON result or the error text. */
    let rpcId = 0
    const callTool = async (
      accessToken: string,
      name: string,
      args: Record<string, unknown>,
    ) => {
      const response = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: ++rpcId,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      })
      if (response.status !== 200) return { status: response.status }
      const body = (await response.json()) as {
        result: { isError?: boolean; content: Array<{ text: string }> }
      }
      const text = body.result.content[0]!.text
      return body.result.isError
        ? { status: 200, error: text }
        : { status: 200, data: JSON.parse(text) as ToolData }
    }

    // 1. Discovery points at this origin's MCP URL.
    const metadata = (await (
      await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)
    ).json()) as { resource: string }
    assert.equal(metadata.resource, `${ORIGIN}/mcp`)

    // 2. Register a public client; no secret is issued.
    const registered = (await (
      await fetch(`${base}/oauth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Claude',
          redirect_uris: [REDIRECT],
          token_endpoint_auth_method: 'none',
        }),
      })
    ).json()) as { client_id: string; client_secret?: string }
    clientId = registered.client_id
    assert.equal(registered.client_secret, undefined)

    // 3. Authorize, then approve as the signed-in user.
    const verifier = crypto.randomBytes(32).toString('base64url')
    const challenge = crypto
      .createHash('sha256')
      .update(verifier)
      .digest('base64url')
    const authorize = await fetch(
      `${base}/oauth/authorize?${new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: REDIRECT,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 'abc',
        resource: `${ORIGIN}/mcp`,
      })}`,
      { redirect: 'manual' },
    )
    assert.equal(authorize.status, 302)
    const consentUrl = new URL(authorize.headers.get('location')!)
    assert.equal(consentUrl.origin, ORIGIN)
    const requestId = decodeURIComponent(consentUrl.pathname.split('/').pop()!)

    const withoutOrigin = await fetch(
      `${base}/api/oauth/requests/${encodeURIComponent(requestId)}/approve`,
      { method: 'POST', headers: { cookie } },
    )
    assert.equal(withoutOrigin.status, 403, 'approve needs a same-origin call')

    const approved = (await (
      await fetch(
        `${base}/api/oauth/requests/${encodeURIComponent(requestId)}/approve`,
        { method: 'POST', headers: { cookie, origin: ORIGIN } },
      )
    ).json()) as { redirectTo: string }
    const back = new URL(approved.redirectTo)
    assert.equal(back.origin + back.pathname, REDIRECT)
    assert.equal(back.searchParams.get('state'), 'abc')
    assert.equal(back.searchParams.get('iss'), ORIGIN)
    const code = back.searchParams.get('code')!

    // 4. A wrong verifier is refused; the right one gets tokens.
    const wrong = await token({
      grant_type: 'authorization_code',
      code,
      code_verifier: crypto.randomBytes(32).toString('base64url'),
      client_id: clientId,
    })
    assert.equal(wrong.status, 400)
    const issued = (await (
      await token({
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        client_id: clientId,
        redirect_uri: REDIRECT,
        resource: `${ORIGIN}/mcp`,
      })
    ).json()) as { access_token: string; refresh_token: string }
    assert.ok(issued.access_token && issued.refresh_token)

    // 5. Tools work, and what the assistant does is attributed to it.
    const created = await callTool(issued.access_token, 'create_reminder', {
      title: 'Water the plants',
      schedule: { kind: 'none' },
    })
    assert.equal(created.data?.created?.createdByAgent, 'Claude')
    const nagging = await callTool(
      issued.access_token,
      'list_needs_attention',
      {},
    )
    const firing = nagging.data?.firings?.find(
      (entry) => entry.reminderId === created.data?.created?.id,
    )
    assert.ok(firing, 'a reminder with no schedule fires at once')
    const done = await callTool(issued.access_token, 'complete_occurrence', {
      occurrenceId: firing.occurrenceId,
    })
    assert.equal(done.data?.completed?.status, 'ACKNOWLEDGED')
    assert.equal(done.data?.completed?.completedByAgent, 'Claude')

    // 6. A checklist someone shared with the user can be changed, as in the app.
    // Its firing is far enough ahead that the edit does not rebuild it as due.
    const shared = await prisma.reminder.create({
      data: {
        userId: sharer.id,
        title: 'Shared chores',
        type: 'TODO',
        typeData: { items: [{ id: 'milk', text: 'Milk' }] },
        schedule: { kind: 'once', timesOfDay: ['09:00'] },
        startDate: '2099-01-05',
        shadeProminence: 'NORMAL',
        shares: {
          create: {
            recipientId: user.id,
            permission: 'EDIT',
            shadeProminence: 'MINIMIZED',
            confirmDone: false,
          },
        },
        occurrences: {
          create: {
            userId: sharer.id,
            scheduledFor: new Date(Date.now() - 60_000),
            firedAt: new Date(Date.now() - 60_000),
            status: 'FIRED',
          },
        },
      },
      include: { occurrences: true },
    })
    const sharedFiring = shared.occurrences[0]!.id
    const read = await callTool(issued.access_token, 'get_reminder', {
      reminderId: shared.id,
    })
    assert.equal(read.data?.reminder?.access, 'shared_with_you')
    assert.equal(read.data?.reminder?.canChange, true)
    assert.equal(read.data?.reminder?.canDelete, false)
    assert.equal(
      read.data?.reminder?.scheduleTimeZone,
      'America/Vancouver',
      "a shared schedule runs in its owner's zone",
    )

    const added = await callTool(issued.access_token, 'update_reminder', {
      reminderId: shared.id,
      version: read.data?.reminder?.version,
      checklist: [...(read.data?.reminder?.checklist ?? []), { text: 'Bread' }],
    })
    assert.equal(added.data?.updated?.access, 'shared_with_you', added.error)
    const afterAdd = await prisma.reminder.findUniqueOrThrow({
      where: { id: shared.id },
      include: { shares: true },
    })
    const items = (
      afterAdd.typeData as { items: Array<{ id: string; text: string }> }
    ).items
    assert.deepEqual(
      items.map((item) => item.text),
      ['Milk', 'Bread'],
    )
    assert.equal(items[0]!.id, 'milk', 'the existing item keeps its id')
    // Each person's own settings survive the other's edit.
    assert.equal(afterAdd.shadeProminence, 'NORMAL')
    assert.equal(afterAdd.shares[0]!.shadeProminence, 'MINIMIZED')
    assert.equal(afterAdd.shares[0]!.confirmDone, false)

    // Its firing can be ticked, snoozed for this person only, and completed.
    const ticked = await callTool(issued.access_token, 'check_item', {
      occurrenceId: sharedFiring,
      itemId: 'milk',
    })
    assert.equal(ticked.data?.firing?.checklist?.[0]?.checked, true)
    const snoozed = await callTool(issued.access_token, 'snooze_occurrence', {
      occurrenceId: sharedFiring,
      minutes: 10,
    })
    assert.equal(snoozed.error, undefined)
    const ownersFiring = await prisma.reminderOccurrence.findUniqueOrThrow({
      where: { id: sharedFiring },
    })
    assert.equal(ownersFiring.status, 'FIRED', 'the owner is still nagged')
    const unticked = await callTool(issued.access_token, 'check_item', {
      occurrenceId: sharedFiring,
      itemId: 'milk',
      checked: false,
    })
    assert.equal(
      unticked.data?.firing?.status,
      'SNOOZED',
      "a tick answers with this person's own snooze",
    )
    const finished = await callTool(
      issued.access_token,
      'complete_occurrence',
      { occurrenceId: sharedFiring },
    )
    assert.equal(finished.data?.completed?.completedByAgent, 'Claude')
    const reopened = await callTool(issued.access_token, 'undo_complete', {
      occurrenceId: sharedFiring,
    })
    assert.equal(reopened.data?.reopened?.status, 'FIRED', reopened.error)

    // Only the owner may delete it, and the refusal says so.
    const refused = await callTool(issued.access_token, 'delete_reminder', {
      reminderId: shared.id,
    })
    assert.match(refused.error ?? '', /only the owner can delete/)
    assert.ok(await prisma.reminder.findUnique({ where: { id: shared.id } }))

    // Without a grant the reminder does not exist for the assistant.
    const unshared = await prisma.reminder.create({
      data: {
        userId: sharer.id,
        title: 'Private',
        schedule: { kind: 'never', timesOfDay: [] },
        startDate: '2026-12-09',
      },
    })
    for (const [tool, args] of [
      [
        'update_reminder',
        { version: unshared.updatedAt.toISOString(), title: 'Taken over' },
      ],
      ['delete_reminder', {}],
    ] as const) {
      const attempt = await callTool(issued.access_token, tool, {
        reminderId: unshared.id,
        ...args,
      })
      assert.match(attempt.error ?? '', /not found/)
    }

    // Reminders the user owns but has offered to someone (a pending invitation),
    // shared with a member, or was assigned, can be changed and deleted.
    const offered = await prisma.reminder.create({
      data: {
        userId: user.id,
        title: 'Offered',
        schedule: { kind: 'never', timesOfDay: [] },
        startDate: '2026-12-09',
        invitations: {
          create: {
            email: 'someone-new@example.test',
            invitedBy: { connect: { id: user.id } },
            permission: 'EDIT',
          },
        },
      },
    })
    const assigned = await prisma.reminder.create({
      data: {
        userId: user.id,
        title: 'Assigned',
        schedule: { kind: 'never', timesOfDay: [] },
        startDate: '2026-12-09',
        assignment: {
          create: {
            creator: { connect: { id: sharer.id } },
            recipient: { connect: { id: user.id } },
            recipientEmail: user.email,
            title: 'Assigned',
            state: 'ACTIVE',
          },
        },
      },
    })
    const sharedByUser = await prisma.reminder.create({
      data: {
        userId: user.id,
        title: 'Shared by the user',
        schedule: { kind: 'never', timesOfDay: [] },
        startDate: '2026-12-09',
        shares: { create: { recipientId: sharer.id, permission: 'EDIT' } },
      },
    })
    for (const [reminder, access] of [
      [sharedByUser, 'shared_by_you'],
      [offered, 'shared_by_you'],
      [assigned, 'assigned_to_you'],
    ] as const) {
      const changed = await callTool(issued.access_token, 'update_reminder', {
        reminderId: reminder.id,
        version: reminder.updatedAt.toISOString(),
        title: 'Changed by an assistant',
      })
      assert.equal(changed.data?.updated?.access, access, changed.error)
      const removed = await callTool(issued.access_token, 'delete_reminder', {
        reminderId: reminder.id,
      })
      assert.equal(removed.data?.deleted, reminder.id, removed.error)
    }
    const assignment = await prisma.reminderAssignment.findFirstOrThrow({
      where: { creatorId: sharer.id },
    })
    assert.equal(assignment.state, 'DECLINED', 'its creator sees it declined')

    // 7. The bearer token never authenticates the app's own API.
    const api = await fetch(`${base}/api/reminders`, {
      headers: { authorization: `Bearer ${issued.access_token}` },
    })
    assert.equal(api.status, 401)

    // 8. Refresh rotates; reuse after the grace window revokes the connection.
    const refreshed = (await (
      await token({
        grant_type: 'refresh_token',
        refresh_token: issued.refresh_token,
        client_id: clientId,
      })
    ).json()) as { access_token: string; refresh_token: string }
    assert.ok(refreshed.access_token)
    await prisma.oAuthToken.updateMany({
      where: { kind: 'REFRESH', revokedAt: { not: null } },
      data: { revokedAt: new Date(Date.now() - 60_000) },
    })
    const reused = await token({
      grant_type: 'refresh_token',
      refresh_token: issued.refresh_token,
      client_id: clientId,
    })
    assert.equal(reused.status, 400)
    const afterReuse = await callTool(
      refreshed.access_token,
      'list_reminders',
      {},
    )
    assert.equal(afterReuse.status, 401, 'reuse revoked the whole grant')

    // 9. Replaying a code revokes the tokens it produced.
    const replay = await token({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      client_id: clientId,
    })
    assert.equal(replay.status, 400)

    // 10. The revoked grant is no longer listed in Settings.
    const listed = (await (
      await fetch(`${base}/api/oauth/grants`, { headers: { cookie } })
    ).json()) as { apps: unknown[]; mcpUrl: string }
    assert.equal(listed.apps.length, 0)
    assert.equal(listed.mcpUrl, `${ORIGIN}/mcp`)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    await prisma.user.deleteMany({ where: { email: { in: emails } } })
    if (clientId) {
      await prisma.oAuthClient.deleteMany({ where: { id: clientId } })
    }
    await prisma.$disconnect()
  }
})
