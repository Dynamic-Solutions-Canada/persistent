/**
 * Share and assignment requests against PostgreSQL and real routing (#35), run by
 * `npm run test:integration` (TEST-7). A pending request must grant nothing: the
 * recipient cannot list, sync, act on, or be alerted by the reminder until they
 * accept, and signing in never accepts on their behalf. Needs DATABASE_URL to name
 * a migrated, disposable database ending in `_test`; it replaces its users.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'

const testUrl = process.env.DATABASE_URL

/** A single connection keeps session settings deterministic; refuse any non-test database. */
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
}

test('share and assignment requests grant nothing until accepted', async () => {
  configureTestDatabase()
  const { prisma } = await import('../../apps/api/src/lib/prisma.js')
  const { createApp } = await import('../../apps/api/src/app.js')
  const { createSession } =
    await import('../../apps/api/src/lib/auth-session.js')
  const { claimShareInvitations } =
    await import('../../apps/api/src/lib/share-invitations.js')
  const { claimPendingAssignments } =
    await import('../../apps/api/src/lib/assignments.js')
  const { participantIds } =
    await import('../../apps/api/src/lib/share-access.js')
  const server = createApp().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const origin = `http://127.0.0.1:${address.port}`

  /** Call the API as a signed-in user, with a JSON body when one is given. */
  async function call(
    method: string,
    path: string,
    cookie: string,
    body?: unknown,
  ): Promise<Response> {
    return fetch(`${origin}${path}`, {
      method,
      headers: {
        cookie,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  }

  /** Create an account with a live session and return its id and cookie. */
  async function account(email: string) {
    const user = await prisma.user.create({
      data: { email, displayName: email.split('@')[0] },
    })
    const session = await createSession(user.id)
    return { user, cookie: `persistent_auth=${session.secret}` }
  }

  /** Everything the recipient could see of a reminder through each read path. */
  async function recipientView(cookie: string, reminderId: string) {
    const received = (await (
      await call('GET', '/api/shares/received', cookie)
    ).json()) as { reminders: Array<{ id: string }> }
    const sync = (await (
      await call('GET', '/api/sync/occurrences', cookie)
    ).json()) as {
      alarms: Array<{ reminderId?: string; occurrenceId: string }>
    }
    const active = (await (
      await call('GET', '/api/occurrences?scope=active', cookie)
    ).json()) as { occurrences: Array<{ reminderId: string }> }
    return {
      listed: received.reminders.some((r) => r.id === reminderId),
      synced: JSON.stringify(sync).includes(reminderId),
      active: active.occurrences.some((o) => o.reminderId === reminderId),
    }
  }

  try {
    await prisma.user.deleteMany()
    const owner = await account('owner@example.test')
    const friend = await account('friend@example.test')

    // An unscheduled reminder fires the moment it is saved, so there is a live
    // firing a pending recipient must not be able to reach.
    const created = await call('POST', '/api/reminders', owner.cookie, {
      title: 'CHM Orders',
      type: 'NONE',
      schedule: { kind: 'none', timesOfDay: [] },
      startDate: new Date().toISOString().slice(0, 10),
    })
    assert.equal(created.status, 201)
    const { reminder } = (await created.json()) as { reminder: { id: string } }
    const firing = await prisma.reminderOccurrence.findFirstOrThrow({
      where: { reminderId: reminder.id },
    })

    // Sharing with an existing account only asks.
    const shared = await call(
      'PUT',
      `/api/shares/${reminder.id}`,
      owner.cookie,
      { email: 'friend@example.test', permission: 'EDIT' },
    )
    assert.equal(shared.status, 200)
    const { share } = (await shared.json()) as {
      share: { pending: boolean; awaitingResponse?: boolean }
    }
    assert.equal(share.pending, true)
    assert.equal(share.awaitingResponse, true)
    assert.equal(await prisma.reminderShare.count(), 0)

    // The pending recipient reaches nothing.
    assert.deepEqual(await recipientView(friend.cookie, reminder.id), {
      listed: false,
      synced: false,
      active: false,
    })
    assert.equal(
      (await call('GET', `/api/shares/${reminder.id}`, friend.cookie)).status,
      404,
    )
    assert.equal(
      (
        await call(
          'POST',
          `/api/occurrences/${firing.id}/ack`,
          friend.cookie,
          {},
        )
      ).status,
      404,
    )
    assert.deepEqual(await participantIds(reminder.id, owner.user.id), [
      owner.user.id,
    ])

    // Signing in again never accepts on the recipient's behalf.
    await claimShareInvitations(friend.user)
    assert.equal(await prisma.reminderShare.count(), 0)

    // They see the request, with its title and sender.
    const listed = (await (
      await call('GET', '/api/requests', friend.cookie)
    ).json()) as {
      requests: Array<{
        kind: string
        id: string
        title: string
        fromName: string
      }>
    }
    assert.deepEqual(
      listed.requests.map(({ kind, id, title, fromName }) => ({
        kind,
        id,
        title,
        fromName,
      })),
      [
        {
          kind: 'share',
          id: reminder.id,
          title: 'CHM Orders',
          fromName: 'owner',
        },
      ],
    )

    // The owner's roster shows them as awaiting a response.
    const roster = (await (
      await call('GET', `/api/shares/${reminder.id}`, owner.cookie)
    ).json()) as {
      shares: Array<{ email: string; awaitingResponse?: boolean }>
    }
    assert.equal(roster.shares[0]?.awaitingResponse, true)

    // Someone else cannot answer it for them.
    const stranger = await account('stranger@example.test')
    assert.equal(
      (
        await call(
          'POST',
          `/api/requests/share/${reminder.id}/accept`,
          stranger.cookie,
        )
      ).status,
      404,
    )

    // Declining removes the request and grants nothing.
    assert.equal(
      (
        await call(
          'POST',
          `/api/requests/share/${reminder.id}/decline`,
          friend.cookie,
        )
      ).status,
      200,
    )
    assert.equal(await prisma.shareRequest.count(), 0)
    assert.equal(await prisma.reminderShare.count(), 0)

    // Asked again and accepted, it becomes a normal share with full access.
    await call('PUT', `/api/shares/${reminder.id}`, owner.cookie, {
      email: 'friend@example.test',
      permission: 'EDIT',
    })
    assert.equal(
      (
        await call(
          'POST',
          `/api/requests/share/${reminder.id}/accept`,
          friend.cookie,
        )
      ).status,
      200,
    )
    assert.equal(await prisma.shareRequest.count(), 0)
    assert.deepEqual(await recipientView(friend.cookie, reminder.id), {
      listed: true,
      synced: true,
      active: true,
    })

    // Withdrawing an unanswered request removes it.
    const other = await account('other@example.test')
    await call('PUT', `/api/shares/${reminder.id}`, owner.cookie, {
      email: 'other@example.test',
      permission: 'EDIT',
    })
    assert.equal(
      (
        await call(
          'DELETE',
          `/api/shares/${reminder.id}/${other.user.id}`,
          owner.cookie,
        )
      ).status,
      200,
    )
    assert.equal(
      await prisma.shareRequest.count({
        where: { recipientId: other.user.id },
      }),
      0,
    )

    // Sharing while creating a reminder asks too: a request, never a share.
    const withShares = await call('POST', '/api/reminders', owner.cookie, {
      title: 'Book the venue',
      type: 'NONE',
      schedule: { kind: 'none', timesOfDay: [] },
      startDate: new Date().toISOString().slice(0, 10),
      shares: [{ email: 'stranger@example.test', permission: 'EDIT' }],
    })
    assert.equal(withShares.status, 201)
    const venue = ((await withShares.json()) as { reminder: { id: string } })
      .reminder
    assert.equal(
      await prisma.reminderShare.count({ where: { reminderId: venue.id } }),
      0,
    )
    assert.equal(
      await prisma.shareRequest.count({
        where: { reminderId: venue.id, recipientId: stranger.user.id },
      }),
      1,
    )
    assert.deepEqual(await recipientView(stranger.cookie, venue.id), {
      listed: false,
      synced: false,
      active: false,
    })

    // An assignment to an existing account creates nothing until accepted.
    const assignmentBody = (title: string) => ({
      recipientEmail: 'friend@example.test',
      reminder: {
        title,
        type: 'NONE',
        schedule: { kind: 'none', timesOfDay: [] },
        startDate: new Date().toISOString().slice(0, 10),
      },
    })
    const assigned = await call(
      'POST',
      '/api/assignments',
      owner.cookie,
      assignmentBody('Water plants'),
    )
    assert.equal(assigned.status, 201)
    const { assignmentId } = (await assigned.json()) as { assignmentId: string }
    const ownedByFriend = () =>
      prisma.reminder.count({ where: { userId: friend.user.id } })
    assert.equal(await ownedByFriend(), 0)
    await claimPendingAssignments(friend.user)
    assert.equal(await ownedByFriend(), 0)
    assert.equal(
      (
        await prisma.reminderAssignment.findUniqueOrThrow({
          where: { id: assignmentId },
        })
      ).state,
      'REQUESTED',
    )

    assert.equal(
      (
        await call(
          'POST',
          `/api/requests/assignment/${assignmentId}/accept`,
          friend.cookie,
        )
      ).status,
      200,
    )
    assert.equal(await ownedByFriend(), 1)
    // A second accept cannot create a second reminder.
    assert.equal(
      (
        await call(
          'POST',
          `/api/requests/assignment/${assignmentId}/accept`,
          friend.cookie,
        )
      ).status,
      404,
    )
    assert.equal(await ownedByFriend(), 1)

    // A declined assignment never creates a reminder.
    const second = (await (
      await call(
        'POST',
        '/api/assignments',
        owner.cookie,
        assignmentBody('Feed cat'),
      )
    ).json()) as { assignmentId: string }
    assert.equal(
      (
        await call(
          'POST',
          `/api/requests/assignment/${second.assignmentId}/decline`,
          friend.cookie,
        )
      ).status,
      200,
    )
    const declined = await prisma.reminderAssignment.findUniqueOrThrow({
      where: { id: second.assignmentId },
    })
    assert.equal(declined.state, 'DECLINED')
    assert.equal(declined.reminderId, null)
    assert.equal(await ownedByFriend(), 1)

    // The sender can withdraw an assignment nobody has answered yet.
    const third = (await (
      await call(
        'POST',
        '/api/assignments',
        owner.cookie,
        assignmentBody('Walk the dog'),
      )
    ).json()) as { assignmentId: string }
    assert.equal(
      (
        await call(
          'DELETE',
          `/api/assignments/sent/${third.assignmentId}`,
          friend.cookie,
        )
      ).status,
      404,
    )
    assert.equal(
      (
        await call(
          'DELETE',
          `/api/assignments/sent/${third.assignmentId}`,
          owner.cookie,
        )
      ).status,
      200,
    )
    assert.equal(
      await prisma.reminderAssignment.count({
        where: { id: third.assignmentId },
      }),
      0,
    )

    // History search (POST, term in the body) finds only what each person can
    // see: the owner finds their acknowledged reminder, a stranger finds nothing.
    await prisma.reminderOccurrence.updateMany({
      where: { reminderId: reminder.id },
      data: { status: 'ACKNOWLEDGED', acknowledgedAt: new Date() },
    })
    const search = async (cookie: string, q: string) =>
      (
        (await (
          await call('POST', '/api/occurrences/history/search', cookie, { q })
        ).json()) as { occurrences: Array<{ reminderId: string }> }
      ).occurrences.map((occurrence) => occurrence.reminderId)
    assert.ok((await search(owner.cookie, 'chm ORDERS')).includes(reminder.id))
    assert.deepEqual(await search(stranger.cookie, 'chm'), [])
    assert.deepEqual(await search(owner.cookie, 'no such words'), [])
  } finally {
    await prisma.user.deleteMany()
    server.close()
    await prisma.$disconnect()
  }
})
