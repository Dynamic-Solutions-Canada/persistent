import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  firingWhenLabel,
  isRingingAlarm,
  readingFiringCard,
} from './firingTone.js'
import { formatWhen } from './datetime.js'

const firedAt = '2026-10-27T17:48:00.000Z'

test('a scheduled firing shows only its due time, on this device clock', () => {
  const label = firingWhenLabel(
    { scheduledFor: firedAt, unscheduled: false },
    '12h',
  )
  assert.equal(label, formatWhen(firedAt, '12h'))
})

test('an unscheduled firing says it has no due date rather than a time', () => {
  const label = firingWhenLabel(
    { scheduledFor: firedAt, unscheduled: true },
    '12h',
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
