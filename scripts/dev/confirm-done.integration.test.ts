/**
 * The Done confirmation setting against PostgreSQL and real routing (GitHub issue
 * #44), run by `npm run test:integration` (TEST-7). It is each person's own: a new
 * reminder starts from its creator's account default, an owner and a share
 * recipient each keep their own choice, and a save that says nothing leaves it
 * alone. Needs DATABASE_URL to name a migrated, disposable database ending in
 * `_test`; it replaces its users.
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

test('the Done confirmation follows the account default and stays personal', async () => {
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

  /** An unscheduled reminder, which fires the moment it is saved. */
  const definition = (title: string) => ({
    title,
    type: 'NONE',
    schedule: { kind: 'none', timesOfDay: [] },
    startDate: new Date().toISOString().slice(0, 10),
  })

  /** Create a reminder and return the server's copy of it. */
  async function create(cookie: string, body: Record<string, unknown>) {
    const response = await call('POST', '/api/reminders', cookie, body)
    assert.equal(response.status, 201)
    const { reminder } = (await response.json()) as {
      reminder: { id: string; confirmDone: boolean; updatedAt: string }
    }
    return reminder
  }

  /** What this person's devices are told about Done on one reminder's firing. */
  async function deviceConfirmsDone(cookie: string, reminderId: string) {
    const sync = (await (
      await call('GET', '/api/sync/occurrences', cookie)
    ).json()) as {
      alarms: Array<{ reminderId: string; confirmDone?: boolean }>
    }
    const alarm = sync.alarms.find((entry) => entry.reminderId === reminderId)
    assert.ok(alarm, 'the firing reaches this person')
    return alarm.confirmDone
  }

  try {
    await prisma.user.deleteMany()
    const owner = await account('owner@example.test')
    const friend = await account('friend@example.test')

    // A new account confirms, and so does a reminder that states no choice.
    const guarded = await create(owner.cookie, definition('Guarded'))
    assert.equal(guarded.confirmDone, true)

    // Turning the account default off changes only that preference.
    const saved = await call('PATCH', '/api/auth/preferences', owner.cookie, {
      confirmDoneDefault: false,
    })
    assert.equal(saved.status, 200)
    const profile = (await saved.json()) as {
      user: { confirmDoneDefault: boolean; emailLanguage: string }
    }
    assert.equal(profile.user.confirmDoneDefault, false)
    assert.equal(profile.user.emailLanguage, 'en-US')
    assert.equal(
      (await call('PATCH', '/api/auth/preferences', owner.cookie, {})).status,
      400,
    )

    // It seeds new reminders only: an explicit choice wins, and the existing
    // reminder keeps the setting it had.
    const single = await create(owner.cookie, definition('Single tap'))
    assert.equal(single.confirmDone, false)
    const explicit = await create(owner.cookie, {
      ...definition('Explicit'),
      confirmDone: true,
    })
    assert.equal(explicit.confirmDone, true)
    assert.equal(
      (await prisma.reminder.findUniqueOrThrow({ where: { id: guarded.id } }))
        .confirmDone,
      true,
    )

    // A share recipient starts guarded, whatever the owner chose.
    await prisma.reminderShare.create({
      data: { reminderId: single.id, recipientId: friend.user.id },
    })
    assert.equal(await deviceConfirmsDone(owner.cookie, single.id), false)
    assert.equal(await deviceConfirmsDone(friend.cookie, single.id), true)

    // The recipient's own choice lands on their grant, never on the reminder.
    await prisma.reminderShare.create({
      data: { reminderId: explicit.id, recipientId: friend.user.id },
    })
    const recipientEdit = await call(
      'PUT',
      `/api/reminders/${explicit.id}`,
      friend.cookie,
      {
        ...definition('Explicit'),
        confirmDone: false,
        expectedUpdatedAt: explicit.updatedAt,
      },
    )
    assert.equal(recipientEdit.status, 200)
    const edited = (await recipientEdit.json()) as {
      reminder: { confirmDone: boolean; updatedAt: string }
    }
    assert.equal(edited.reminder.confirmDone, false)
    assert.equal(await deviceConfirmsDone(friend.cookie, explicit.id), false)
    assert.equal(await deviceConfirmsDone(owner.cookie, explicit.id), true)
    const received = (await (
      await call('GET', '/api/shares/received', friend.cookie)
    ).json()) as {
      reminders: Array<{
        id: string
        editableReminder: { confirmDone: boolean }
      }>
    }
    assert.equal(
      received.reminders.find((entry) => entry.id === explicit.id)
        ?.editableReminder.confirmDone,
      false,
    )

    // A save that states no choice (a client older than the setting) changes
    // neither person's.
    const silentEdit = await call(
      'PUT',
      `/api/reminders/${explicit.id}`,
      owner.cookie,
      {
        ...definition('Explicit, renamed'),
        expectedUpdatedAt: edited.reminder.updatedAt,
      },
    )
    assert.equal(silentEdit.status, 200)
    assert.equal(await deviceConfirmsDone(owner.cookie, explicit.id), true)
    assert.equal(await deviceConfirmsDone(friend.cookie, explicit.id), false)
  } finally {
    await prisma.user.deleteMany()
    server.close()
    await prisma.$disconnect()
  }
})
