import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  emptyForm,
  fromReminder,
  isFormDirty,
  isScheduleEdited,
  offersToClearPending,
  toInput,
  type FormState,
} from './formState.js'
import type { Reminder, Schedule } from '@persistent/shared'

function form(overrides: Partial<FormState> = {}): FormState {
  return { ...emptyForm(), ...overrides }
}

test('an untouched form is not dirty', () => {
  const original = form()
  assert.equal(isFormDirty(original, { ...original }), false)
})

test('editing the title is dirty', () => {
  const original = form({ title: 'Water plants' })
  assert.equal(
    isFormDirty(original, { ...original, title: 'Water the plants' }),
    true,
  )
})

test('editing a checklist item is dirty', () => {
  const original = form({ type: 'TODO', todos: [{ id: 'a', text: 'Milk' }] })
  assert.equal(
    isFormDirty(original, {
      ...original,
      todos: [{ id: 'a', text: 'Oat milk' }],
    }),
    true,
  )
})

test('reordering checklist items is dirty', () => {
  const original = form({
    type: 'TODO',
    todos: [
      { id: 'a', text: 'Milk' },
      { id: 'b', text: 'Bread' },
    ],
  })
  const reordered = {
    ...original,
    todos: [original.todos[1]!, original.todos[0]!],
  }
  assert.equal(isFormDirty(original, reordered), true)
})

test('fields the chosen type does not save are not a change', () => {
  // Typed a medication, then switched the reminder to a plain one: the rows are
  // still in form state but no longer saved, so leaving loses nothing.
  const original = form({ type: 'NONE' })
  const strayMedication = {
    ...original,
    medications: [{ name: 'Ibuprofen', unit: 'mg', quantity: '200' }],
  }
  assert.equal(isFormDirty(original, strayMedication), false)
})

test('weekday choices left behind by a schedule that no longer uses them are not a change', () => {
  const original = form({ when: 'scheduled', kind: 'daily' })
  assert.equal(
    isFormDirty(original, { ...original, daysOfWeek: [0, 6] }),
    false,
  )
})

test('a schedule change that does get saved is dirty', () => {
  const original = form({ when: 'scheduled', kind: 'weekly', daysOfWeek: [1] })
  assert.equal(isFormDirty(original, { ...original, daysOfWeek: [1, 3] }), true)
})

// --- Notes (When = Never) ----------------------------------------------------

/** A saved reminder, enough of one for the two conversions to round-trip it. */
function reminder(
  schedule: Schedule,
  overrides: Partial<Reminder> = {},
): Reminder {
  return {
    id: 'r1',
    title: 'Wifi password',
    details: 'hunter2',
    type: 'NONE',
    typeData: {},
    schedule,
    persistence: 'PERSISTENT',
    soundIntervalSeconds: null,
    sounds: { notification: null, nag: null, alarm: null },
    shadeProminence: 'INHERIT',
    escalateAfterMinutes: null,
    escalateAtTime: null,
    escalateEmail: null,
    escalateEmailMessage: null,
    escalateEmailAfterMinutes: null,
    active: true,
    startDate: '2026-08-02',
    endDate: null,
    checkedItemIds: [],
    hideCheckedItems: false,
    confirmDone: true,
    lastOccurrence: null,
    shareCount: 0,
    invitationCount: 0,
    createdByAgent: null,
    createdAt: '2026-08-02T09:00:00.000Z',
    updatedAt: '2026-08-02T09:00:00.000Z',
    ...overrides,
  }
}

test('a note saves as the `never` schedule, with no time of day', () => {
  const input = toInput(
    form({ when: 'never', timesOfDay: ['08:00'], kind: 'daily' }),
  )
  assert.equal(input.schedule.kind, 'never')
  assert.deepEqual(input.schedule.timesOfDay, [])
})

test('a note round-trips through the editor as a note', () => {
  // The bug this guards is the one `none` had before it was a real stored kind:
  // reopening a note must not show it as something that fires.
  const state = fromReminder(reminder({ kind: 'never', timesOfDay: [] }))
  assert.equal(state.when, 'never')
  assert.equal(toInput(state).schedule.kind, 'never')
})

test('a note drops escalation rather than saving a promise nothing can keep', () => {
  const input = toInput(
    form({
      when: 'never',
      escalate: true,
      escalateAfterMinutes: '15',
      escalateEmailEnabled: true,
      escalateEmail: 'someone@example.com',
    }),
  )
  assert.equal(input.escalateAfterMinutes, null)
  assert.equal(input.escalateAtTime, null)
  assert.equal(input.escalateEmail, null)
  assert.equal(input.escalateEmailAfterMinutes, null)
})

test('a reminder with no due date saves as a plain notification, keeping the choices for later', () => {
  const draft = form({
    when: 'now',
    persistence: 'ALARM',
    escalate: true,
    escalateAfterMinutes: '15',
    escalateEmailEnabled: true,
    escalateEmail: 'someone@example.com',
  })
  const input = toInput(draft)
  assert.equal(input.persistence, 'PERSISTENT')
  assert.equal(input.escalateAfterMinutes, null)
  assert.equal(input.escalateAtTime, null)
  assert.equal(input.escalateEmail, null)
  assert.equal(input.escalateEmailAfterMinutes, null)
  // Giving it a schedule brings the alarm back.
  assert.equal(toInput({ ...draft, when: 'scheduled' }).persistence, 'ALARM')
})

test('a note has no end date — there is no run of firings to stop', () => {
  assert.equal(
    toInput(form({ when: 'never', endDate: '2026-12-31' })).endDate,
    null,
  )
})

test('a note keeps the repeat the user had picked, ready for it to fire again', () => {
  // `kind` is remembered while When is Never, so switching back to Schedule it
  // lands on the weekly schedule that was set up rather than resetting it.
  const state = form({ when: 'never', kind: 'weekly', daysOfWeek: [1, 3] })
  const scheduled = toInput({ ...state, when: 'scheduled' })
  assert.equal(scheduled.schedule.kind, 'weekly')
  assert.deepEqual(scheduled.schedule.daysOfWeek, [1, 3])
})

test('switching a firing reminder to a note is a change worth stopping for', () => {
  const original = form({ when: 'scheduled', kind: 'daily' })
  assert.equal(isFormDirty(original, { ...original, when: 'never' }), true)
})

test('an existing medication reminder still saves its doses', () => {
  const state = form({
    type: 'MEDICATION',
    medications: [{ name: 'Ibuprofen', unit: 'mg', quantity: '200' }],
  })
  assert.deepEqual(toInput(state).typeData, {
    medications: [{ name: 'Ibuprofen', unit: 'mg', quantity: 200 }],
  })
})

test('a schedule edit is told apart from an edit to the wording', () => {
  const original = form({ when: 'scheduled', timesOfDay: ['09:00'] })
  assert.equal(
    isScheduleEdited(original, { ...original, title: 'Renamed' }),
    false,
  )
  assert.equal(
    isScheduleEdited(original, { ...original, timesOfDay: ['10:00'] }),
    true,
  )
  assert.equal(
    isScheduleEdited(original, { ...original, startDate: '2099-01-01' }),
    true,
  )
})

test('clearing pending firings is offered only for a schedule that stays a schedule', () => {
  const daily = form({ when: 'scheduled', timesOfDay: ['09:00'] })
  // A time change keeps a real schedule: offer.
  assert.equal(
    offersToClearPending(daily, { ...daily, timesOfDay: ['10:00'] }),
    true,
  )
  // Wording only: nothing about the schedule to clear for.
  assert.equal(
    offersToClearPending(daily, { ...daily, title: 'Renamed' }),
    false,
  )
  // Taking the schedule away keeps the pending firing as the only one; clearing it
  // would end the reminder.
  assert.equal(offersToClearPending(daily, { ...daily, when: 'now' }), false)
  // Gaining a schedule retires the immediate firing anyway.
  const unscheduled = form({ when: 'now' })
  assert.equal(
    offersToClearPending(unscheduled, {
      ...unscheduled,
      when: 'scheduled',
      timesOfDay: ['09:00'],
    }),
    false,
  )
})

// --- Every N (GitHub issue #43) ------------------------------------------------

test('a legacy every-N-days reminder opens as Daily with its count, unchanged', () => {
  const state = fromReminder(
    reminder({ kind: 'interval', everyNDays: 3, timesOfDay: ['09:00'] }),
  )
  assert.equal(state.kind, 'daily')
  assert.equal(state.every, '3')
  assert.deepEqual(toInput(state).schedule, {
    kind: 'daily',
    timesOfDay: ['09:00'],
    every: 3,
    skipWeekends: false,
  })
  // Opening it is not an edit.
  assert.equal(isFormDirty(state, state), false)
})

test('a legacy custom-days reminder opens as Weekly', () => {
  const state = fromReminder(
    reminder({ kind: 'custom', daysOfWeek: [1, 3], timesOfDay: ['09:00'] }),
  )
  assert.equal(state.kind, 'weekly')
  assert.equal(toInput(state).schedule.kind, 'weekly')
})

test('a count of 1 is left out, so existing reminders keep their exact shape', () => {
  const schedule: Schedule = {
    kind: 'monthly',
    daysOfMonth: [1],
    lastDayOfMonth: false,
    timesOfDay: ['09:00'],
  }
  assert.deepEqual(toInput(fromReminder(reminder(schedule))).schedule, schedule)
})

test('every N weeks saves its count and the week start it was made with', () => {
  const input = toInput(
    form({
      when: 'scheduled',
      kind: 'weekly',
      daysOfWeek: [1],
      every: '2',
      weekStart: 1,
    }),
  )
  assert.equal(input.schedule.every, 2)
  assert.equal(input.schedule.weekStart, 1)
})

test('a count above the kind cap saves as the cap', () => {
  const input = toInput(
    form({ when: 'scheduled', kind: 'yearly', every: '99' }),
  )
  assert.equal(input.schedule.every, 25)
})

test('the Done confirmation choice round-trips and starts from the account default', () => {
  // A new reminder takes whatever Settings > Reminders says; unset means on.
  assert.equal(emptyForm().confirmDone, true)
  assert.equal(emptyForm({ confirmDone: false }).confirmDone, false)

  const saved = reminder(
    { kind: 'none', timesOfDay: [] },
    { confirmDone: false },
  )
  const loaded = fromReminder(saved)
  assert.equal(loaded.confirmDone, false)
  assert.equal(toInput(loaded).confirmDone, false)
  // Turning it back on is an edit like any other.
  assert.equal(isFormDirty(loaded, { ...loaded, confirmDone: true }), true)
})
