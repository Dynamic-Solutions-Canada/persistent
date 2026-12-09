/** Owners and recipients must never inherit another participant's personal notification settings. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reminderForActor } from './personal-notification-settings.js'

test('owner and each shared member have independent notification prominence', () => {
  const reminder = {
    userId: 'owner',
    shadeProminence: 'MINIMIZED' as const,
    confirmDone: true,
    title: 'Shared title',
  }
  const share = { shadeProminence: 'NORMAL' as const, confirmDone: true }
  assert.equal(
    reminderForActor(reminder, 'owner', share).shadeProminence,
    'MINIMIZED',
  )
  assert.equal(
    reminderForActor(reminder, 'member', share).shadeProminence,
    'NORMAL',
  )
  assert.equal(
    reminderForActor(reminder, 'member', null).shadeProminence,
    'INHERIT',
  )
  assert.equal(reminder.shadeProminence, 'MINIMIZED')
  assert.equal(
    reminderForActor(reminder, 'member', share).title,
    reminder.title,
  )
})

test("turning the Done confirmation off is each person's own choice", () => {
  const reminder = {
    userId: 'owner',
    shadeProminence: 'INHERIT' as const,
    confirmDone: false,
  }
  const guarded = { shadeProminence: 'INHERIT' as const, confirmDone: true }
  const single = { shadeProminence: 'INHERIT' as const, confirmDone: false }
  // The owner's single tap never reaches a member who kept the guard.
  assert.equal(reminderForActor(reminder, 'owner', guarded).confirmDone, false)
  assert.equal(reminderForActor(reminder, 'member', guarded).confirmDone, true)
  // A member's single tap never reaches an owner who kept the guard.
  const ownerGuarded = { ...reminder, confirmDone: true }
  assert.equal(
    reminderForActor(ownerGuarded, 'member', single).confirmDone,
    false,
  )
  assert.equal(
    reminderForActor(ownerGuarded, 'owner', single).confirmDone,
    true,
  )
  // No grant row at hand: the guard is the safe side.
  assert.equal(reminderForActor(reminder, 'member', null).confirmDone, true)
})
