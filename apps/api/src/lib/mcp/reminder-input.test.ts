/**
 * How an assistant's reminder fields become the app's own reminder input: the
 * shared schema still decides what is valid, checklist ids are kept or minted,
 * fields an assistant cannot set are carried through, and an assistant can
 * never set email escalation.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

// The module chain reaches lib/env.ts, which needs a database URL to load.
process.env.DATABASE_URL ??= 'postgresql://localhost:5432/test'
const { newReminderBase, toReminderInput } = await import('./reminder-input.js')

test('a plain reminder takes the defaults and the given schedule', () => {
  const input = toReminderInput(newReminderBase('2026-12-09'), {
    title: 'Call the dentist',
    schedule: { kind: 'once', timesOfDay: ['09:30'] },
  })
  assert.equal(input.title, 'Call the dentist')
  assert.equal(input.persistence, 'PERSISTENT')
  assert.equal(input.startDate, '2026-12-09')
  assert.deepEqual(input.schedule.timesOfDay, ['09:30'])
  assert.equal(input.escalateEmail, null)
})

test('invalid fields are refused in the shared schema’s words, naming the field', () => {
  assert.throws(
    () =>
      toReminderInput(newReminderBase('2026-12-09'), {
        title: 'Daily',
        schedule: { kind: 'daily', timesOfDay: [] },
      }),
    /Invalid schedule\.timesOfDay: Pick at least one time of day\./,
  )
  assert.throws(
    () =>
      toReminderInput(newReminderBase('2026-12-09'), {
        title: 'Pills',
        type: 'MEDICATION',
        schedule: { kind: 'none', timesOfDay: [] },
      }),
    /needs at least one entry in `medications`/,
  )
})

test('a checklist keeps known item ids and mints ids for new items', () => {
  const base = {
    ...newReminderBase('2026-12-09'),
    title: 'Groceries',
    type: 'TODO' as const,
    typeData: { items: [{ id: 'milk', text: 'Milk' }] },
  }
  const input = toReminderInput(base, {
    checklist: [
      { id: 'milk', text: 'Oat milk' },
      { text: 'Eggs' },
      { id: 'forged', text: 'Bread' },
    ],
  })
  const items = (
    input.typeData as { items: Array<{ id: string; text: string }> }
  ).items
  assert.equal(items[0]!.id, 'milk')
  assert.equal(items[0]!.text, 'Oat milk')
  assert.notEqual(items[1]!.id, 'milk')
  assert.notEqual(items[2]!.id, 'forged', 'unknown ids are not trusted')
  assert.equal(new Set(items.map((item) => item.id)).size, 3)
})

test('an update keeps what the assistant cannot see or set', () => {
  const base = {
    ...newReminderBase('2026-12-01'),
    title: 'Rent',
    schedule: {
      kind: 'monthly' as const,
      timesOfDay: ['08:00'],
      daysOfMonth: [1],
    },
    escalateEmail: 'landlord@example.com',
    escalateEmailAfterMinutes: 60,
    soundIntervalSeconds: 30,
  }
  const input = toReminderInput(base, { title: 'Pay rent' })
  assert.equal(input.title, 'Pay rent')
  assert.equal(input.escalateEmail, 'landlord@example.com')
  assert.equal(input.escalateEmailAfterMinutes, 60)
  assert.equal(input.soundIntervalSeconds, 30)
  assert.deepEqual(input.schedule.daysOfMonth, [1])
})

test('switching to an alarm drops a time-based escalation instead of failing', () => {
  const base = {
    ...newReminderBase('2026-12-09'),
    title: 'Stretch',
    escalateAfterMinutes: 15,
  }
  const input = toReminderInput(base, { persistence: 'ALARM' })
  assert.equal(input.persistence, 'ALARM')
  assert.equal(input.escalateAfterMinutes, null)
})
