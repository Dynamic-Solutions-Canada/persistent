import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  firingWhenLabel,
  isRingingAlarm,
  readingFiringCard,
} from './firingTone.js'

const firedAt = '2026-10-27T17:48:00.000Z'

test('a scheduled firing shows only its due time', () => {
  const label = firingWhenLabel(
    { scheduledFor: firedAt, unscheduled: false },
    '12h',
    'America/Toronto',
  )
  assert.match(label ?? '', /^Oct 27, 2026, 1:48/)
})

test('an unscheduled firing says it has no due date rather than a time', () => {
  const label = firingWhenLabel(
    { scheduledFor: firedAt, unscheduled: true },
    '12h',
    'America/Toronto',
  )
  assert.equal(label, 'No due date')
})

test('a firing in the reading dialog is a visible soft surface', () => {
  const card = readingFiringCard({ color: 'warning', variant: 'outlined' })
  assert.deepEqual(card, { color: 'neutral', variant: 'soft' })
})

test('an escalation keeps its danger tint', () => {
  const card = readingFiringCard({ color: 'danger', variant: 'soft' })
  assert.deepEqual(card, { color: 'danger', variant: 'soft' })
})

test('only a due Alarm reminder is ringing; snoozed, done or soft ones are not', () => {
  assert.equal(
    isRingingAlarm({ persistence: 'ALARM' }, { status: 'FIRED' }),
    true,
  )
  for (const status of ['SNOOZED', 'ACKNOWLEDGED', 'PENDING'] as const)
    assert.equal(isRingingAlarm({ persistence: 'ALARM' }, { status }), false)
  assert.equal(
    isRingingAlarm({ persistence: 'PERSISTENT' }, { status: 'FIRED' }),
    false,
  )
})
