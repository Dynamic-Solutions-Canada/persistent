/**
 * Which Home Assistant trigger each firing broadcast becomes. A first fire, a
 * snooze coming due and an escalation must stay distinct, so an automation that
 * asked for one never runs on the others (docs/home-assistant-integration.md).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

// The module imports Prisma, whose env refuses to load without a database URL.
// Nothing here connects.
process.env.DATABASE_URL ??= 'postgresql://localhost:5432/test'
const { classifyFiring } = await import('./integration-events.js')

const firedAt = '2026-12-06T14:00:00.000Z'

test('a first fire, a revival and an escalation are different events', () => {
  assert.equal(
    classifyFiring('fired', {
      status: 'FIRED',
      firedAt,
      lastNotifiedAt: firedAt,
    }),
    'reminder.fired',
  )
  assert.equal(
    classifyFiring('fired', {
      status: 'FIRED',
      firedAt,
      lastNotifiedAt: '2026-12-06T14:10:00.000Z',
    }),
    'reminder.refired',
  )
  assert.equal(
    classifyFiring('fired', {
      status: 'ESCALATED',
      firedAt,
      lastNotifiedAt: '2026-12-06T14:30:00.000Z',
    }),
    'reminder.escalated',
  )
})

test('status changes map to completed and snoozed', () => {
  const at = (status: 'ACKNOWLEDGED' | 'SNOOZED') =>
    classifyFiring('changed', { status, firedAt, lastNotifiedAt: firedAt })
  assert.equal(at('ACKNOWLEDGED'), 'reminder.completed')
  assert.equal(at('SNOOZED'), 'reminder.snoozed')
})

test('a change back to fired, pending or a retired status raises nothing', () => {
  for (const status of ['FIRED', 'PENDING', 'SUPERSEDED', 'MISSED'] as const) {
    assert.equal(
      classifyFiring('changed', { status, firedAt, lastNotifiedAt: firedAt }),
      null,
    )
  }
})
