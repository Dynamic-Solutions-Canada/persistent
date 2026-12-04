import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reminderMatchesSearch, searchTerms } from './search.js'

const reminder = (
  overrides: Partial<Parameters<typeof reminderMatchesSearch>[0]> = {},
) => ({
  title: 'Café run',
  details: 'Pick up oat milk',
  type: 'NONE' as const,
  typeData: {},
  ...overrides,
})

test('matches every word, ignoring case and accents', () => {
  assert.equal(reminderMatchesSearch(reminder(), searchTerms('CAFE oat')), true)
  assert.equal(
    reminderMatchesSearch(reminder(), searchTerms('cafe soy')),
    false,
  )
})

test('an empty query matches everything', () => {
  assert.equal(reminderMatchesSearch(reminder(), searchTerms('   ')), true)
})

test('searches checklist items and medication names', () => {
  const todo = reminder({
    title: 'Groceries',
    details: null,
    type: 'TODO',
    typeData: { items: [{ id: 'a', text: 'Dried mango' }] },
  })
  assert.equal(reminderMatchesSearch(todo, searchTerms('mango')), true)
  const meds = reminder({
    title: 'Morning',
    details: null,
    type: 'MEDICATION',
    typeData: { medications: [{ name: 'Metformin', dose: '500 mg' }] },
  })
  assert.equal(reminderMatchesSearch(meds, searchTerms('metformin')), true)
})

test('matches inside text with no spaces, as in Chinese', () => {
  assert.equal(
    reminderMatchesSearch(
      reminder({ title: '买牛奶和面包' }),
      searchTerms('牛奶'),
    ),
    true,
  )
})
