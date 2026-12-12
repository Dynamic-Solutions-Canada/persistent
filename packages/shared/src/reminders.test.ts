import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  hideCheckedInputSchema,
  MAX_TODO_ITEMS,
  reminderBodyText,
  reminderContentInputSchema,
  reminderInputSchema,
  reminderUpdateInputSchema,
  renameTodoItemInputSchema,
  reminderSchema,
  selectableReminderTypes,
  snoozeInputSchema,
  initialSharesSchema,
  toReminderSounds,
  todoItems,
  todoProgress,
  withTodoItem,
  withoutTodoItem,
  withTodoItemText,
  withTodoOrder,
  uncheckedTodoCount,
  doneNeedsConfirm,
} from './reminders.js'

const base = {
  title: 'Test',
  schedule: { kind: 'once' as const, timesOfDay: ['08:00'] },
  startDate: '2026-06-24',
}

test('snooze input accepts duration or exact time, but not a mixed request', () => {
  const until = '2026-06-25T09:30:00.000Z'
  assert.deepEqual(snoozeInputSchema.parse({ minutes: 30 }), { minutes: 30 })
  assert.deepEqual(snoozeInputSchema.parse({ until }), { until })
  assert.equal(
    snoozeInputSchema.safeParse({ minutes: 30, until }).success,
    false,
  )
})

test('shadeProminence defaults to INHERIT when omitted', () => {
  const parsed = reminderInputSchema.parse(base)
  assert.equal(parsed.shadeProminence, 'INHERIT')
})

test('shadeProminence accepts NORMAL and MINIMIZED', () => {
  assert.equal(
    reminderInputSchema.parse({ ...base, shadeProminence: 'NORMAL' })
      .shadeProminence,
    'NORMAL',
  )
  assert.equal(
    reminderInputSchema.parse({ ...base, shadeProminence: 'MINIMIZED' })
      .shadeProminence,
    'MINIMIZED',
  )
})

test('shadeProminence rejects unknown values', () => {
  assert.equal(
    reminderInputSchema.safeParse({ ...base, shadeProminence: 'LOUD' }).success,
    false,
  )
})

// --- Per-reminder sounds -----------------------------------------------------

test('a reminder overrides no sounds when none are given', () => {
  assert.deepEqual(reminderInputSchema.parse(base).sounds, {
    notification: null,
    nag: null,
    alarm: null,
  })
})

test('each of the three sounds can be overridden on its own', () => {
  const parsed = reminderInputSchema.parse({
    ...base,
    sounds: {
      alarm: { uri: 'content://media/external/audio/media/7', title: 'Argon' },
    },
  })
  assert.deepEqual(parsed.sounds.alarm, {
    uri: 'content://media/external/audio/media/7',
    title: 'Argon',
  })
  assert.equal(parsed.sounds.notification, null)
  assert.equal(parsed.sounds.nag, null)
})

test('a sound needs both a uri and the title it was picked under', () => {
  // The title is the cross-device fallback, so a choice without one is not a choice.
  assert.equal(
    reminderInputSchema.safeParse({
      ...base,
      sounds: { alarm: { uri: 'content://x' } },
    }).success,
    false,
  )
})

test('toReminderSounds reads an unparseable column as overriding nothing', () => {
  // Never as silence: the device falls back to its own tone, so a junk column
  // costs the user their chosen tone and never the reminder itself.
  const empty = { notification: null, nag: null, alarm: null }
  assert.deepEqual(toReminderSounds({}), empty)
  assert.deepEqual(toReminderSounds(null), empty)
  assert.deepEqual(toReminderSounds('nonsense'), empty)
  assert.deepEqual(toReminderSounds({ alarm: 'content://x' }), empty)
})

// --- Unscheduled ("no date or time") reminders -------------------------------

test('an unscheduled reminder parses with no times of day', () => {
  const parsed = reminderInputSchema.parse({
    ...base,
    schedule: { kind: 'none', timesOfDay: [] },
  })
  assert.equal(parsed.schedule.kind, 'none')
  assert.deepEqual(parsed.schedule.timesOfDay, [])
})

test('an unscheduled reminder rejects a time of day', () => {
  // 'none' means no wall-clock firing at all; carrying a time would be ambiguous.
  const result = reminderInputSchema.safeParse({
    ...base,
    schedule: { kind: 'none', timesOfDay: ['08:00'] },
  })
  assert.equal(result.success, false)
})

test('every other kind still requires at least one time of day', () => {
  for (const kind of ['once', 'daily'] as const) {
    const result = reminderInputSchema.safeParse({
      ...base,
      schedule: { kind, timesOfDay: [] },
    })
    assert.equal(result.success, false, `${kind} should require a time of day`)
  }
})

// --- Monthly schedules -------------------------------------------------------

test('monthly parses with days of the month', () => {
  const parsed = reminderInputSchema.parse({
    ...base,
    schedule: { kind: 'monthly', timesOfDay: ['09:00'], daysOfMonth: [1, 15] },
  })
  assert.deepEqual(parsed.schedule.daysOfMonth, [1, 15])
})

test('monthly accepts "last day of the month" with no numbered day', () => {
  // "The last day" is a complete schedule on its own — there is no number to pick.
  const parsed = reminderInputSchema.parse({
    ...base,
    schedule: { kind: 'monthly', timesOfDay: ['09:00'], lastDayOfMonth: true },
  })
  assert.equal(parsed.schedule.lastDayOfMonth, true)
})

test('monthly with neither a day nor the last day is rejected', () => {
  const result = reminderInputSchema.safeParse({
    ...base,
    schedule: { kind: 'monthly', timesOfDay: ['09:00'] },
  })
  assert.equal(result.success, false)
})

test('a day of the month outside 1-31 is rejected', () => {
  for (const day of [0, 32]) {
    const result = reminderInputSchema.safeParse({
      ...base,
      schedule: { kind: 'monthly', timesOfDay: ['09:00'], daysOfMonth: [day] },
    })
    assert.equal(result.success, false, `day ${day} should be rejected`)
  }
})

// --- Checklist (TODO) reminders ----------------------------------------------

const todoBase = { ...base, type: 'TODO' as const }

test('a checklist reminder parses with items', () => {
  const parsed = reminderInputSchema.parse({
    ...todoBase,
    typeData: {
      items: [
        { id: 'a', text: 'Vitamins' },
        { id: 'b', text: 'Inhaler' },
      ],
    },
  })
  assert.deepEqual(
    todoItems(parsed.typeData).map((i) => i.text),
    ['Vitamins', 'Inhaler'],
  )
})

test('a checklist reminder with no items is rejected', () => {
  // A TODO with nothing to tick is just a reminder — say so rather than saving a
  // type whose whole point is the list.
  assert.equal(
    reminderInputSchema.safeParse({ ...todoBase, typeData: {} }).success,
    false,
  )
})

test('duplicate item ids are rejected — one tick must never mark two items', () => {
  const result = reminderInputSchema.safeParse({
    ...todoBase,
    typeData: {
      items: [
        { id: 'a', text: 'Vitamins' },
        { id: 'a', text: 'Inhaler' },
      ],
    },
  })
  assert.equal(result.success, false)
})

test('a non-TODO reminder is unaffected by the checklist rules', () => {
  assert.equal(
    reminderInputSchema.safeParse({ ...base, type: 'MEDICATION', typeData: {} })
      .success,
    true,
  )
})

test('the removed TASK / APPOINTMENT types are rejected', () => {
  // They only ever changed an icon, so they were dropped and existing rows fell
  // back to NONE; a client still sending one should fail loudly, not silently.
  for (const type of ['TASK', 'APPOINTMENT']) {
    assert.equal(
      reminderInputSchema.safeParse({ ...base, type }).success,
      false,
      `${type} should be rejected`,
    )
  }
})

test('progress ignores ticks left behind by a deleted item', () => {
  // Editing the reminder can remove an item an in-flight firing had already
  // ticked; that stale id must not push "done" past the number of items.
  const items = [{ id: 'a', text: 'Vitamins' }]
  assert.deepEqual(todoProgress(items, ['a', 'gone']), { done: 1, total: 1 })
})

test('a body with a checklist keeps one item per line', () => {
  const body = reminderBodyText({
    type: 'TODO',
    typeData: {
      items: [
        { id: 'a', text: 'Milk' },
        { id: 'b', text: 'Bread' },
      ],
    },
    details: 'From the corner shop',
  })
  assert.equal(body, '• Milk\n• Bread\nFrom the corner shop')
})

// --- Notes (schedule kind `never`) -------------------------------------------

test('a note parses with no times of day', () => {
  const parsed = reminderInputSchema.parse({
    ...base,
    schedule: { kind: 'never', timesOfDay: [] },
  })
  assert.equal(parsed.schedule.kind, 'never')
  assert.deepEqual(parsed.schedule.timesOfDay, [])
})

test('a note rejects a time of day', () => {
  // `never` means no firing at all; a time would claim one.
  const result = reminderInputSchema.safeParse({
    ...base,
    schedule: { kind: 'never', timesOfDay: ['08:00'] },
  })
  assert.equal(result.success, false)
})

test('a reminder with no due date can be neither an alarm nor escalate', () => {
  const undated = { kind: 'none' as const, timesOfDay: [] }
  for (const setting of [
    { persistence: 'ALARM' as const },
    { escalateAfterMinutes: 15 },
    { escalateAtTime: '09:00' },
    { escalateEmail: 'someone@example.com', escalateEmailAfterMinutes: 60 },
  ]) {
    const result = reminderInputSchema.safeParse({
      ...base,
      schedule: undated,
      ...setting,
    })
    assert.equal(
      result.success,
      false,
      `${JSON.stringify(setting)} should be rejected without a due date`,
    )
  }
  // A plain undated reminder, nagging on an interval, is still fine.
  assert.equal(
    reminderInputSchema.safeParse({
      ...base,
      schedule: undated,
      soundIntervalSeconds: 300,
    }).success,
    true,
  )
})

test('a note rejects escalation — there is no firing for anyone to ignore', () => {
  const note = { kind: 'never' as const, timesOfDay: [] }
  for (const escalation of [
    { escalateAfterMinutes: 15 },
    { escalateAtTime: '09:00' },
    { escalateEmail: 'someone@example.com', escalateEmailAfterMinutes: 60 },
  ]) {
    const result = reminderInputSchema.safeParse({
      ...base,
      schedule: note,
      ...escalation,
    })
    assert.equal(
      result.success,
      false,
      `${JSON.stringify(escalation)} should be rejected on a note`,
    )
  }
})

test('a note still accepts the reminder fields it does use', () => {
  const parsed = reminderInputSchema.parse({
    ...base,
    title: 'Wifi password',
    details: 'hunter2',
    schedule: { kind: 'never', timesOfDay: [] },
  })
  assert.equal(parsed.details, 'hunter2')
})

test('a note carries its own checked items; everything else defaults to none', () => {
  // Ticks normally belong to an occurrence. A note has none, so the reminder
  // itself holds them — see docs/notification-behavior.md §7.
  const parsed = reminderSchema.parse({
    id: 'r1',
    title: 'Camping kit',
    details: null,
    type: 'TODO',
    typeData: { items: [{ id: 'cp-1', text: 'Tent' }] },
    schedule: { kind: 'never', timesOfDay: [] },
    persistence: 'PERSISTENT',
    soundIntervalSeconds: null,
    shadeProminence: 'INHERIT',
    escalateAfterMinutes: null,
    escalateAtTime: null,
    escalateEmail: null,
    escalateEmailMessage: null,
    escalateEmailAfterMinutes: null,
    active: true,
    startDate: '2026-08-02',
    endDate: null,
    checkedItemIds: ['cp-1'],
    createdAt: '2026-08-02T09:00:00.000Z',
    updatedAt: '2026-08-02T09:00:00.000Z',
  })
  assert.deepEqual(parsed.checkedItemIds, ['cp-1'])
})

// --- Hiding ticked checklist items -------------------------------------------

test('hideCheckedItems defaults to expanded on a row that predates the column', () => {
  // Older API responses and older persisted cache entries carry no such field;
  // a checklist must render whole rather than collapsed when nobody has asked.
  const parsed = reminderSchema.parse({
    id: 'r1',
    title: 'Camping kit',
    details: null,
    type: 'TODO',
    typeData: { items: [{ id: 'cp-1', text: 'Tent' }] },
    schedule: { kind: 'never', timesOfDay: [] },
    persistence: 'PERSISTENT',
    soundIntervalSeconds: null,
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
    createdAt: '2026-08-02T09:00:00.000Z',
    updatedAt: '2026-08-02T09:00:00.000Z',
  })
  assert.equal(parsed.hideCheckedItems, false)
})

test('the hide-checked input carries the whole state, not a toggle', () => {
  assert.equal(hideCheckedInputSchema.parse({ hidden: true }).hidden, true)
  assert.equal(hideCheckedInputSchema.parse({ hidden: false }).hidden, false)
  // No default: "collapse this" and "expand this" are different requests, and a
  // body that says neither is a bug in the caller rather than a request to expand.
  assert.equal(hideCheckedInputSchema.safeParse({}).success, false)
  assert.equal(
    hideCheckedInputSchema.safeParse({ hidden: 'yes' }).success,
    false,
  )
})

test('saving the editor form cannot change whether checked items are hidden', () => {
  // It is set by a button on the card, never by the form, so the update path must
  // drop it — otherwise every edit would quietly reset how the list is drawn.
  const parsed = reminderInputSchema.parse({ ...base, hideCheckedItems: true })
  assert.equal('hideCheckedItems' in parsed, false)
})

// --- Type availability -------------------------------------------------------

test('medication is offered for a new reminder', () => {
  assert.deepEqual([...selectableReminderTypes], ['NONE', 'TODO', 'MEDICATION'])
})

test('initial sharing grants normalize email and reject unsupported access', () => {
  assert.deepEqual(
    initialSharesSchema.parse([
      { email: '  ALEX@Example.test ', permission: 'ACT' },
    ]),
    [{ email: 'alex@example.test', permission: 'ACT' }],
  )
  assert.equal(
    initialSharesSchema.safeParse([
      { email: 'alex@example.test', permission: 'OWNER' },
    ]).success,
    false,
  )
  assert.equal(
    initialSharesSchema.safeParse(
      Array(21).fill({ email: 'a@example.com', permission: 'VIEW' }),
    ).success,
    false,
  )
})

test('medication is still a valid stored type — existing reminders keep their doses', () => {
  const parsed = reminderInputSchema.parse({
    ...base,
    type: 'MEDICATION',
    typeData: {
      medications: [{ name: 'Ibuprofen', quantity: 200, unit: 'mg' }],
    },
  })
  assert.equal(parsed.type, 'MEDICATION')
  assert.equal(
    reminderBodyText({ ...parsed, details: parsed.details ?? null }),
    'Ibuprofen 200 mg',
  )
})

test('a checklist body omits the items this firing has already ticked', () => {
  const source = {
    type: 'TODO' as const,
    typeData: {
      items: [
        { id: 'a', text: 'Milk' },
        { id: 'b', text: 'Bread' },
      ],
    },
    details: 'From the corner shop',
  }
  assert.equal(reminderBodyText(source, ['a']), '• Bread\nFrom the corner shop')
  // Every item, unfiltered, when no ticks are supplied (an interactive checklist).
  assert.equal(
    reminderBodyText(source),
    '• Milk\n• Bread\nFrom the corner shop',
  )
})

test('a fully-ticked checklist falls back to details alone', () => {
  const source = {
    type: 'TODO' as const,
    typeData: { items: [{ id: 'a', text: 'Milk' }] },
    details: 'From the corner shop',
  }
  assert.equal(reminderBodyText(source, ['a']), 'From the corner shop')
})

// --- Adding a checklist item from a card ------------------------------------

test('withTodoItem appends to the end of the checklist', () => {
  const typeData = { items: [{ id: 'a', text: 'Milk' }] }
  const next = withTodoItem(typeData, { id: 'b', text: 'Bread' })
  assert.deepEqual(todoItems(next), [
    { id: 'a', text: 'Milk' },
    { id: 'b', text: 'Bread' },
  ])
})

test('withTodoItem starts a checklist that has none yet', () => {
  assert.deepEqual(todoItems(withTodoItem({}, { id: 'a', text: 'Milk' })), [
    { id: 'a', text: 'Milk' },
  ])
})

test('withTodoItem ignores an id the list already carries', () => {
  // Ids are client-minted, so the same id arriving twice is one add replayed —
  // the same rule the endpoint applies, so the optimistic cache matches it.
  const typeData = { items: [{ id: 'a', text: 'Milk' }] }
  assert.equal(withTodoItem(typeData, { id: 'a', text: 'Milk' }), typeData)
})

test('withTodoItem leaves the rest of typeData alone', () => {
  // A reminder that was once a medication still holds its doses; adding a
  // checklist line must not be the write that drops them.
  const next = withTodoItem(
    { medications: [{ name: 'Ibuprofen' }] },
    { id: 'a', text: 'Milk' },
  )
  assert.deepEqual(next.medications, [{ name: 'Ibuprofen' }])
})

test('withoutTodoItem removes only the named item and is safe to replay', () => {
  const typeData = {
    items: [
      { id: 'a', text: 'Milk' },
      { id: 'b', text: 'Bread' },
    ],
    other: 'kept',
  }
  const next = withoutTodoItem(typeData, 'a')
  assert.deepEqual(todoItems(next), [{ id: 'b', text: 'Bread' }])
  assert.equal(next.other, 'kept')
  assert.equal(withoutTodoItem(next, 'a'), next)
})

test('reading-view text edits contain exactly one valid field', () => {
  assert.equal(
    reminderContentInputSchema.safeParse({ title: 'Updated' }).success,
    true,
  )
  assert.equal(
    reminderContentInputSchema.safeParse({ details: null }).success,
    true,
  )
  assert.equal(
    reminderContentInputSchema.safeParse({ title: '   ' }).success,
    false,
  )
  assert.equal(
    reminderContentInputSchema.safeParse({ title: 'Updated', details: 'Body' })
      .success,
    false,
  )
  assert.equal(reminderContentInputSchema.safeParse({}).success, false)
})

test('a checklist is capped at MAX_TODO_ITEMS', () => {
  const items = Array.from({ length: MAX_TODO_ITEMS + 1 }, (_v, i) => ({
    id: `i${i}`,
    text: `Item ${i}`,
  }))
  assert.equal(
    reminderInputSchema.safeParse({
      ...base,
      type: 'TODO',
      typeData: { items },
    }).success,
    false,
  )
  assert.equal(
    reminderInputSchema.safeParse({
      ...base,
      type: 'TODO',
      typeData: { items: items.slice(0, MAX_TODO_ITEMS) },
    }).success,
    true,
  )
})

// --- Reordering a checklist from a card ---------------------------------------

test('withTodoOrder sorts the checklist by the given ranking', () => {
  const typeData = {
    items: [
      { id: 'a', text: 'Milk' },
      { id: 'b', text: 'Bread' },
      { id: 'c', text: 'Eggs' },
    ],
  }
  assert.deepEqual(
    todoItems(withTodoOrder(typeData, ['c', 'a', 'b'])).map((i) => i.id),
    ['c', 'a', 'b'],
  )
})

test('withTodoOrder keeps an item the ranking never heard of, at the end', () => {
  // The other device added 'd' after this order was decided. A whole-list write would
  // drop it; a ranking leaves it alone.
  const typeData = {
    items: [
      { id: 'a', text: 'Milk' },
      { id: 'b', text: 'Bread' },
      { id: 'd', text: 'Jam' },
    ],
  }
  assert.deepEqual(
    todoItems(withTodoOrder(typeData, ['b', 'a'])).map((i) => i.id),
    ['b', 'a', 'd'],
  )
})

test('withTodoOrder ignores an id that is no longer on the list', () => {
  const typeData = {
    items: [
      { id: 'a', text: 'Milk' },
      { id: 'b', text: 'Bread' },
    ],
  }
  assert.deepEqual(
    todoItems(withTodoOrder(typeData, ['gone', 'b', 'a'])).map((i) => i.id),
    ['b', 'a'],
  )
})

test('withTodoOrder is idempotent — a replayed reorder changes nothing', () => {
  const typeData = {
    items: [
      { id: 'a', text: 'Milk' },
      { id: 'b', text: 'Bread' },
    ],
  }
  const once = withTodoOrder(typeData, ['b', 'a'])
  assert.deepEqual(
    todoItems(withTodoOrder(once, ['b', 'a'])).map((i) => i.id),
    ['b', 'a'],
  )
})

test('withTodoOrder leaves the rest of typeData alone', () => {
  const next = withTodoOrder(
    {
      medications: [{ name: 'Ibuprofen' }],
      items: [{ id: 'a', text: 'Milk' }],
    },
    ['a'],
  )
  assert.deepEqual(next.medications, [{ name: 'Ibuprofen' }])
})

// --- Renaming a checklist item ------------------------------------------------

test('withTodoItemText changes only the named item, keeping ids and order', () => {
  const typeData = {
    items: [
      { id: 'a', text: 'Milk' },
      { id: 'b', text: 'Bread' },
    ],
  }
  const next = withTodoItemText(typeData, 'b', 'Sourdough')
  assert.deepEqual(todoItems(next), [
    { id: 'a', text: 'Milk' },
    { id: 'b', text: 'Sourdough' },
  ])
})

test('withTodoItemText ignores an id the list no longer has', () => {
  const typeData = { items: [{ id: 'a', text: 'Milk' }] }
  assert.equal(withTodoItemText(typeData, 'gone', 'Anything'), typeData)
})

test('withTodoItemText leaves the rest of typeData alone', () => {
  const next = withTodoItemText(
    {
      medications: [{ name: 'Ibuprofen' }],
      items: [{ id: 'a', text: 'Milk' }],
    },
    'a',
    'Oat milk',
  )
  assert.deepEqual(next.medications, [{ name: 'Ibuprofen' }])
})

test('collaboration comparison values survive parsing without trimming the original text', () => {
  const version = '2026-10-18T12:00:00.000Z'
  assert.equal(
    reminderUpdateInputSchema.parse({ ...base, expectedUpdatedAt: version })
      .expectedUpdatedAt,
    version,
  )
  assert.equal(
    reminderContentInputSchema.parse({
      title: 'New',
      expectedText: ' Original ',
    }).expectedText,
    ' Original ',
  )
  assert.equal(
    renameTodoItemInputSchema.parse({ text: 'New', expectedText: ' Original ' })
      .expectedText,
    ' Original ',
  )
  assert.equal(
    reminderContentInputSchema.parse({ details: 'New', expectedText: '' })
      .expectedText,
    '',
  )
})

test('invalid collaboration versions cannot bypass validation', () => {
  assert.equal(
    reminderUpdateInputSchema.safeParse({
      ...base,
      expectedUpdatedAt: 'not-a-version',
    }).success,
    false,
  )
  assert.equal(
    renameTodoItemInputSchema.safeParse({ text: 'New', expectedText: null })
      .success,
    false,
  )
})

test('uncheckedTodoCount counts unticked checklist items and ignores other types', () => {
  const typeData = {
    items: [
      { id: 'a', text: 'One' },
      { id: 'b', text: 'Two' },
      { id: 'c', text: 'Three' },
    ],
  }
  assert.equal(uncheckedTodoCount({ type: 'TODO', typeData }, ['b']), 2)
  assert.equal(
    uncheckedTodoCount({ type: 'TODO', typeData }, ['a', 'b', 'c']),
    0,
  )
  assert.equal(uncheckedTodoCount({ type: 'NONE', typeData }, []), 0)
})

test('doneNeedsConfirm keeps the confirmation unless it is off and nothing is left unticked', () => {
  const plain = { type: 'NONE' as const, typeData: {} }
  // On, and on for a row written before the setting existed.
  assert.equal(doneNeedsConfirm({ ...plain, confirmDone: true }, []), true)
  assert.equal(doneNeedsConfirm(plain, []), true)
  assert.equal(doneNeedsConfirm({ ...plain, confirmDone: false }, []), false)

  const checklist = {
    type: 'TODO' as const,
    typeData: {
      items: [
        { id: 'a', text: 'Milk' },
        { id: 'b', text: 'Bread' },
      ],
    },
    confirmDone: false,
  }
  // Items left: the confirmation is where "1 left" is said, so it stays.
  assert.equal(doneNeedsConfirm(checklist, ['a']), true)
  assert.equal(doneNeedsConfirm(checklist, ['a', 'b']), false)
})
