import { test } from 'node:test'
import assert from 'node:assert/strict'
import { firingWhenLabel, readingFiringCard } from './firingTone.js'

const firedAt = '2026-10-27T17:48:00.000Z'
const createdAt = '2026-08-01T20:37:00.000Z'

test('a scheduled firing shows only its due time', () => {
  const label = firingWhenLabel(
    { scheduledFor: firedAt, unscheduled: false, createdAt },
    '12h',
    'America/Toronto',
  )
  assert.match(label ?? '', /^Oct 27, 2026, 1:48/)
})

test('an unscheduled firing shows when the reminder was created, not when it fired', () => {
  // A dated reminder switched to "No date or time" fires at the edit, so the
  // firing's own time is not the creation date.
  const label = firingWhenLabel(
    { scheduledFor: firedAt, unscheduled: true, createdAt },
    '12h',
    'America/Toronto',
  )
  assert.match(label ?? '', /^Created: Aug 1, 2026, 4:37/)
})

test('an unscheduled firing without a creation date shows nothing', () => {
  const label = firingWhenLabel(
    { scheduledFor: firedAt, unscheduled: true, createdAt: null },
    '12h',
    'America/Toronto',
  )
  assert.equal(label, null)
})

test('a lone firing has no box of its own inside the reading dialog', () => {
  const card = readingFiringCard(
    { color: 'warning', variant: 'outlined' },
    true,
  )
  assert.equal(card.variant, 'plain')
  assert.equal(card.sx?.bgcolor, 'transparent')
})

test('several firings each get a visible surface', () => {
  const card = readingFiringCard(
    { color: 'warning', variant: 'outlined' },
    false,
  )
  assert.deepEqual(card, { color: 'neutral', variant: 'soft' })
})

test('an escalation keeps its danger tint even when alone', () => {
  const card = readingFiringCard({ color: 'danger', variant: 'soft' }, true)
  assert.deepEqual(card, { color: 'danger', variant: 'soft' })
})
