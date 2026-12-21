/**
 * Acting on a firing the device rang before the server tick marked it (GitHub
 * issue 92), against PostgreSQL and real routing, run by `npm run test:integration`
 * (TEST-7).
 *
 * A device rings at the scheduled minute; the tick marks the firing FIRED up to 30
 * seconds later. A snooze or checklist tick in that gap must stick, and the sync
 * a device pulls next must arm the snoozed alarm for the snooze end, not ring it
 * again at its passed time. Needs DATABASE_URL to name a migrated, disposable
 * database ending in `_test`; it replaces its users.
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

test('a snooze or checklist tick before the tick marks the firing sticks', async () => {
  configureTestDatabase()
  const { prisma } = await import('../../apps/api/src/lib/prisma.js')
  const { createApp } = await import('../../apps/api/src/app.js')
  const { createSession } =
    await import('../../apps/api/src/lib/auth-session.js')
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

  /**
   * A shared alarm reminder with one firing in `status` at `scheduledFor`, as the
   * scheduler leaves it before its tick. Written directly: the API fires a due
   * firing the moment a reminder is saved, which is the very race being skipped.
   */
  async function firing(ownerId: string, memberId: string, scheduledFor: Date) {
    const reminder = await prisma.reminder.create({
      data: {
        userId: ownerId,
        title: 'Take pills',
        type: 'TODO',
        typeData: { items: [{ id: 'blue', text: 'Blue pill' }] },
        persistence: 'ALARM',
        startDate: '2026-01-01',
        schedule: { kind: 'daily', timesOfDay: ['09:00'] },
      },
    })
    await prisma.reminderShare.create({
      data: { reminderId: reminder.id, recipientId: memberId },
    })
    return prisma.reminderOccurrence.create({
      data: { userId: ownerId, reminderId: reminder.id, scheduledFor },
    })
  }

  /** When the caller's next sync would arm the alarm for this firing. */
  async function armedAt(cookie: string, occurrenceId: string) {
    const response = await call('GET', '/api/sync/occurrences', cookie)
    assert.equal(response.status, 200)
    const { alarms } = (await response.json()) as {
      alarms: Array<{ occurrenceId: string; fireAtMs: number }>
    }
    return alarms.find((alarm) => alarm.occurrenceId === occurrenceId)?.fireAtMs
  }

  try {
    await prisma.user.deleteMany()
    const owner = await account('owner@example.test')
    const member = await account('member@example.test')
    const rangAt = new Date(Date.now() - 5_000)
    const tenMinutes = 10 * 60_000

    // The owner snoozes a due firing: it goes straight to SNOOZED, fired when
    // the device rang it, and the next sync arms it for the snooze end.
    const owned = await firing(owner.user.id, member.user.id, rangAt)
    const snoozed = await call(
      'POST',
      `/api/occurrences/${owned.id}/snooze`,
      owner.cookie,
      { minutes: 10 },
    )
    assert.equal(snoozed.status, 200)
    const ownedRow = await prisma.reminderOccurrence.findUniqueOrThrow({
      where: { id: owned.id },
    })
    assert.equal(ownedRow.status, 'SNOOZED')
    assert.equal(ownedRow.firedAt?.getTime(), rangAt.getTime())
    assert.ok(ownedRow.snoozedUntil)
    assert.equal(
      await armedAt(owner.cookie, owned.id),
      ownedRow.snoozedUntil.getTime(),
    )
    assert.ok(
      ownedRow.snoozedUntil.getTime() - Date.now() > tenMinutes - 60_000,
    )
    // The member did not snooze it, so it is nagging for them.
    assert.equal(await armedAt(member.cookie, owned.id), rangAt.getTime())

    // A member snoozes a due firing: it is fired for everyone, and snoozed for
    // the member alone.
    const shared = await firing(owner.user.id, member.user.id, rangAt)
    const memberSnooze = await call(
      'POST',
      `/api/occurrences/${shared.id}/snooze`,
      member.cookie,
      { minutes: 10 },
    )
    assert.equal(memberSnooze.status, 200)
    const sharedRow = await prisma.reminderOccurrence.findUniqueOrThrow({
      where: { id: shared.id },
      include: { recipientAlerts: true },
    })
    assert.equal(sharedRow.status, 'FIRED')
    assert.equal(sharedRow.firedAt?.getTime(), rangAt.getTime())
    const memberUntil = sharedRow.recipientAlerts[0]?.snoozedUntil
    assert.ok(memberUntil)
    assert.equal(await armedAt(member.cookie, shared.id), memberUntil.getTime())
    assert.equal(await armedAt(owner.cookie, shared.id), rangAt.getTime())

    // A checklist tick on a due firing sticks and fires it.
    const ticked = await firing(owner.user.id, member.user.id, rangAt)
    const tick = await call(
      'POST',
      `/api/occurrences/${ticked.id}/check`,
      owner.cookie,
      { itemId: 'blue', checked: true },
    )
    assert.equal(tick.status, 200)
    const tickedRow = await prisma.reminderOccurrence.findUniqueOrThrow({
      where: { id: ticked.id },
    })
    assert.equal(tickedRow.status, 'FIRED')
    assert.equal(tickedRow.firedAt?.getTime(), rangAt.getTime())
    assert.deepEqual(tickedRow.checkedItems, ['blue'])

    // Neither touches a firing that is not due yet.
    const future = await firing(
      owner.user.id,
      member.user.id,
      new Date(Date.now() + 60 * 60_000),
    )
    for (const [path, body] of [
      ['snooze', { minutes: 10 }],
      ['check', { itemId: 'blue', checked: true }],
    ] as const) {
      const response = await call(
        'POST',
        `/api/occurrences/${future.id}/${path}`,
        owner.cookie,
        body,
      )
      assert.equal(response.status, 200)
    }
    const futureRow = await prisma.reminderOccurrence.findUniqueOrThrow({
      where: { id: future.id },
    })
    assert.equal(futureRow.status, 'PENDING')
    assert.equal(futureRow.firedAt, null)
    assert.deepEqual(futureRow.checkedItems, [])
  } finally {
    await prisma.user.deleteMany()
    server.close()
    await prisma.$disconnect()
  }
})
