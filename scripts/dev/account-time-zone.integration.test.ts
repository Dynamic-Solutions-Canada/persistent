/**
 * Moving an account to another time zone against PostgreSQL and real routing
 * (GitHub issue #57), run by `npm run test:integration` (TEST-7). A move keeps
 * every reminder at its clock time in the new zone, replaces the firings already
 * waiting in the old zone instead of adding to them, fires each date and clock
 * time once (so a finished one-time reminder never fires again), and skips a
 * waiting time that has already passed in the new zone. Needs DATABASE_URL to name a migrated, disposable
 * database ending in `_test`; it replaces its users.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { DateTime } from 'luxon'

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

const TORONTO = 'America/Toronto'
const LAGOS = 'Africa/Lagos'

test('a time zone move keeps clock times and replaces waiting firings', async () => {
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

  /** Create a reminder through the API and return its id. */
  async function create(
    cookie: string,
    title: string,
    schedule: Record<string, unknown>,
    startDate: string,
  ): Promise<string> {
    const response = await call('POST', '/api/reminders', cookie, {
      title,
      type: 'NONE',
      schedule,
      startDate,
    })
    assert.equal(response.status, 201)
    const { reminder } = (await response.json()) as { reminder: { id: string } }
    return reminder.id
  }

  /** Every firing of a reminder, oldest first, as ISO instant and status. */
  async function firings(reminderId: string) {
    const rows = await prisma.reminderOccurrence.findMany({
      where: { reminderId },
      orderBy: { scheduledFor: 'asc' },
      select: { scheduledFor: true, status: true },
    })
    return rows.map((row) => ({
      at: row.scheduledFor.toISOString(),
      status: row.status,
    }))
  }

  /** The instant a clock time on a calendar date happens in a zone. */
  const instant = (date: string, time: string, zone: string) =>
    DateTime.fromISO(`${date}T${time}`, { zone }).toUTC().toISO()

  try {
    await prisma.user.deleteMany()
    const user = await prisma.user.create({
      data: { email: 'traveller@example.test', timeZone: TORONTO },
    })
    const session = await createSession(user.id)
    const cookie = `persistent_auth=${session.secret}`

    const now = DateTime.now()
    const todayToronto = now.setZone(TORONTO).toISODate()!
    const tomorrowToronto = now.setZone(TORONTO).plus({ days: 1 }).toISODate()!
    const yesterdayToronto = now
      .setZone(TORONTO)
      .minus({ days: 1 })
      .toISODate()!

    // A repeating reminder: its next two days are waiting as Toronto instants.
    const daily = await create(
      cookie,
      'Daily',
      { kind: 'daily', timesOfDay: ['09:00'] },
      todayToronto,
    )
    // A one-time reminder still ahead, inside the two-day window.
    const upcoming = await create(
      cookie,
      'Tomorrow',
      { kind: 'once', timesOfDay: ['14:36'] },
      tomorrowToronto,
    )
    // A one-time reminder that fired yesterday at noon Toronto time and was
    // finished. Noon Lagos time is also inside the two-day back-fill window, so
    // without the one-shot guard the move would fire it a second time.
    const finished = await prisma.reminder.create({
      data: {
        userId: user.id,
        title: 'Finished',
        type: 'NONE',
        schedule: { kind: 'once', timesOfDay: ['12:00'] },
        startDate: yesterdayToronto,
        updatedAt: new Date(Date.now() - 3 * 86_400_000),
      },
    })
    await prisma.reminderOccurrence.create({
      data: {
        reminderId: finished.id,
        userId: user.id,
        scheduledFor: new Date(instant(yesterdayToronto, '12:00', TORONTO)!),
        status: 'ACKNOWLEDGED',
        acknowledgedAt: new Date(),
      },
    })

    const before = await firings(upcoming)
    assert.deepEqual(before, [
      { at: instant(tomorrowToronto, '14:36', TORONTO), status: 'PENDING' },
    ])

    // An unknown zone is refused with a message a person can act on.
    const invalid = await call('PATCH', '/api/auth/preferences', cookie, {
      timeZone: 'Eastern Standard Time',
    })
    assert.equal(invalid.status, 400)
    assert.equal(
      ((await invalid.json()) as { error: string }).error,
      'Choose a valid time zone.',
    )

    const moved = await call('PATCH', '/api/auth/preferences', cookie, {
      timeZone: LAGOS,
    })
    assert.equal(moved.status, 200)
    const profile = (await moved.json()) as { user: { timeZone: string } }
    assert.equal(profile.user.timeZone, LAGOS)

    // The one-time reminder rings at 2:36 PM Lagos time, once.
    assert.deepEqual(await firings(upcoming), [
      { at: instant(tomorrowToronto, '14:36', LAGOS), status: 'PENDING' },
    ])

    // Every waiting daily firing is now 9:00 Lagos time; none is left at 9:00
    // Toronto time.
    const waiting = (await firings(daily)).filter(
      (firing) => firing.status === 'PENDING',
    )
    assert.ok(waiting.length > 0)
    for (const firing of waiting) {
      const local = DateTime.fromISO(firing.at).setZone(LAGOS)
      assert.equal(local.toFormat('HH:mm'), '09:00', firing.at)
    }

    // The finished one-time reminder keeps its one completed firing.
    assert.deepEqual(await firings(finished.id), [
      {
        at: instant(yesterdayToronto, '12:00', TORONTO),
        status: 'ACKNOWLEDGED',
      },
    ])

    // Choosing the zone the account already has changes nothing.
    const unchanged = await call('PATCH', '/api/auth/preferences', cookie, {
      timeZone: LAGOS,
    })
    assert.equal(unchanged.status, 200)
    assert.deepEqual(await firings(upcoming), [
      { at: instant(tomorrowToronto, '14:36', LAGOS), status: 'PENDING' },
    ])
  } finally {
    await prisma.user.deleteMany()
    server.close()
    await prisma.$disconnect()
  }
})

test('each date and clock time fires once, in either direction of a move', async () => {
  configureTestDatabase()
  const { prisma } = await import('../../apps/api/src/lib/prisma.js')
  const { materializeReminder } =
    await import('../../apps/api/src/lib/scheduler.js')
  const { changeAccountTimeZone } =
    await import('../../apps/api/src/lib/account-time-zone.js')

  // A fixed clock, far from the real one, so every expectation is exact:
  // 12:00 UTC is 1:00 PM in Lagos and 8:00 AM in Toronto (daylight time).
  const now = new Date('2030-06-10T12:00:00Z')
  const noBackfill = { backfillOneShot: false }

  /** A reminder owned by `userId`, created directly. */
  const reminder = (
    userId: string,
    title: string,
    schedule: Record<string, unknown>,
    startDate: string,
  ) =>
    prisma.reminder.create({
      data: { userId, title, type: 'NONE', schedule, startDate },
    })

  /** Each firing of a reminder as "instant status slot", oldest first. */
  async function firings(reminderId: string): Promise<string[]> {
    const rows = await prisma.reminderOccurrence.findMany({
      where: { reminderId },
      orderBy: { scheduledFor: 'asc' },
    })
    return rows.map(
      (row) =>
        `${row.scheduledFor.toISOString()} ${row.status} ${row.localSlot}`,
    )
  }

  try {
    await prisma.user.deleteMany()

    // Westward, Lagos to Toronto: today's 9:00 already rang in Lagos and comes
    // round again in Toronto later today. It must not ring twice.
    const west = await prisma.user.create({
      data: { email: 'west@example.test', timeZone: LAGOS },
    })
    const daily = await reminder(
      west.id,
      'Pills',
      { kind: 'daily', timesOfDay: ['09:00'] },
      '2030-06-01',
    )
    const done = await reminder(
      west.id,
      'Call',
      { kind: 'once', timesOfDay: ['09:00'] },
      '2030-06-10',
    )
    for (const id of [daily.id, done.id]) {
      await prisma.reminderOccurrence.create({
        data: {
          reminderId: id,
          userId: west.id,
          scheduledFor: new Date('2030-06-10T08:00:00Z'),
          localSlot: '2030-06-10T09:00',
          status: 'ACKNOWLEDGED',
          acknowledgedAt: new Date('2030-06-10T08:05:00Z'),
        },
      })
    }
    await materializeReminder(daily, LAGOS, now, noBackfill)
    assert.deepEqual(await firings(daily.id), [
      '2030-06-10T08:00:00.000Z ACKNOWLEDGED 2030-06-10T09:00',
      '2030-06-11T08:00:00.000Z PENDING 2030-06-11T09:00',
      '2030-06-12T08:00:00.000Z PENDING 2030-06-12T09:00',
    ])

    await changeAccountTimeZone(west.id, TORONTO, now)
    assert.deepEqual(await firings(daily.id), [
      '2030-06-10T08:00:00.000Z ACKNOWLEDGED 2030-06-10T09:00',
      '2030-06-11T13:00:00.000Z PENDING 2030-06-11T09:00',
    ])
    // A background cycle that read the old zone before the move stores nothing.
    await materializeReminder(daily, LAGOS, now, noBackfill)
    assert.deepEqual(await firings(daily.id), [
      '2030-06-10T08:00:00.000Z ACKNOWLEDGED 2030-06-10T09:00',
      '2030-06-11T13:00:00.000Z PENDING 2030-06-11T09:00',
    ])

    // The finished one-time reminder stays finished, also after an edit and
    // the back-fill a save brings.
    await prisma.reminder.update({
      where: { id: done.id },
      data: { title: 'Call back' },
    })
    const edited = await prisma.reminder.findUniqueOrThrow({
      where: { id: done.id },
    })
    await materializeReminder(edited, TORONTO, now)
    assert.deepEqual(await firings(done.id), [
      '2030-06-10T08:00:00.000Z ACKNOWLEDGED 2030-06-10T09:00',
    ])

    // Eastward, Toronto to Lagos: today's 10:00 and 11:00 are still ahead in
    // Toronto but already past in Lagos. They are skipped, not fired late.
    const east = await prisma.user.create({
      data: { email: 'east@example.test', timeZone: TORONTO },
    })
    const morning = await reminder(
      east.id,
      'Stretch',
      { kind: 'daily', timesOfDay: ['10:00'] },
      '2030-06-01',
    )
    const errand = await reminder(
      east.id,
      'Errand',
      { kind: 'once', timesOfDay: ['11:00'] },
      '2030-06-10',
    )
    await materializeReminder(morning, TORONTO, now, noBackfill)
    await materializeReminder(errand, TORONTO, now, noBackfill)
    assert.deepEqual(await firings(errand.id), [
      '2030-06-10T15:00:00.000Z PENDING 2030-06-10T11:00',
    ])

    await changeAccountTimeZone(east.id, LAGOS, now)
    assert.deepEqual(await firings(morning.id), [
      '2030-06-11T09:00:00.000Z PENDING 2030-06-11T10:00',
      '2030-06-12T09:00:00.000Z PENDING 2030-06-12T10:00',
    ])
    assert.deepEqual(await firings(errand.id), [])
    // The background cycle does not bring the skipped time back.
    await materializeReminder(errand, LAGOS, now, noBackfill)
    assert.deepEqual(await firings(errand.id), [])

    // A one-time reminder with two times of day: the later time enters the
    // two-day window after the earlier one has fired, and still fires.
    const twice = await reminder(
      west.id,
      'Twice',
      { kind: 'once', timesOfDay: ['09:00', '17:00'] },
      '2030-06-13',
    )
    await materializeReminder(
      twice,
      TORONTO,
      new Date('2030-06-11T14:00:00Z'),
      noBackfill,
    )
    await prisma.reminderOccurrence.updateMany({
      where: { reminderId: twice.id },
      data: { status: 'ACKNOWLEDGED' },
    })
    await materializeReminder(
      twice,
      TORONTO,
      new Date('2030-06-11T22:00:00Z'),
      noBackfill,
    )
    assert.deepEqual(await firings(twice.id), [
      '2030-06-13T13:00:00.000Z ACKNOWLEDGED 2030-06-13T09:00',
      '2030-06-13T21:00:00.000Z PENDING 2030-06-13T17:00',
    ])
  } finally {
    await prisma.user.deleteMany()
    await prisma.$disconnect()
  }
})
