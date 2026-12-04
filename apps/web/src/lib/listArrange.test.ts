import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Reminder } from '@persistent/shared'
import { arrangeList } from './listArrange.js'
import { DEFAULT_LIST_VIEW, sanitizeView } from './listView.js'

const reminder = (overrides: Partial<Reminder>): Reminder =>
  ({
    id: overrides.title ?? 'r',
    title: 'Untitled',
    type: 'NONE',
    active: true,
    createdAt: '2026-12-01T12:00:00.000Z',
    ...overrides,
  }) as Reminder

const items = [
  { reminder: reminder({ title: 'Banana', type: 'TODO' }), received: false },
  { reminder: reminder({ title: 'apple', type: 'NONE' }), received: true },
  {
    reminder: reminder({ title: 'Cherry', type: 'NONE', active: false }),
    received: false,
  },
]
const titles = (groups: { items: { reminder: Reminder }[] }[]) =>
  groups.flatMap((group) => group.items.map((item) => item.reminder.title))

test('the default view keeps the list order in one unlabelled group', () => {
  const arranged = arrangeList('notes', items, DEFAULT_LIST_VIEW)
  assert.equal(arranged.groups.length, 1)
  assert.equal(arranged.groups[0]?.label, null)
  assert.deepEqual(titles(arranged.groups), ['Banana', 'apple', 'Cherry'])
  assert.equal(arranged.hidden, 0)
})

test('title sort ignores case', () => {
  const arranged = arrangeList('notes', items, {
    ...DEFAULT_LIST_VIEW,
    sort: 'title',
  })
  assert.deepEqual(titles(arranged.groups), ['apple', 'Banana', 'Cherry'])
})

test('filters count what they hide', () => {
  const arranged = arrangeList('upcoming', items, {
    ...DEFAULT_LIST_VIEW,
    owner: 'mine',
    showPaused: false,
  })
  assert.deepEqual(titles(arranged.groups), ['Banana'])
  assert.equal(arranged.hidden, 2)
})

test('grouping by sharing puts mine before shared', () => {
  const arranged = arrangeList('notes', items, {
    ...DEFAULT_LIST_VIEW,
    group: 'shared',
  })
  assert.deepEqual(
    arranged.groups.map((group) => group.key),
    ['mine', 'shared'],
  )
})

test('Upcoming groups by calendar date of the next firing, soonest first', () => {
  const now = new Date(2026, 11, 4, 9, 0)
  const at = (days: number) => new Date(2026, 11, 4 + days, 10, 0)
  const arranged = arrangeList(
    'upcoming',
    [
      { reminder: reminder({ title: 'Later' }), received: false, next: at(9) },
      { reminder: reminder({ title: 'Today' }), received: false, next: at(0) },
      { reminder: reminder({ title: 'None' }), received: false, next: null },
      { reminder: reminder({ title: 'Soon' }), received: false, next: at(3) },
    ],
    { ...DEFAULT_LIST_VIEW, group: 'date' },
    now,
  )
  assert.deepEqual(
    arranged.groups.map((group) => group.key),
    ['today', 'nextWeek', 'laterThisMonth', 'none'],
  )
})

test('Current never keeps filters, even if some were stored', () => {
  const view = sanitizeView('current', {
    owner: 'shared',
    types: ['TODO'],
    sort: 'newest',
  })
  assert.equal(view.owner, 'all')
  assert.deepEqual(view.types, [])
  assert.equal(view.sort, 'default')
})
