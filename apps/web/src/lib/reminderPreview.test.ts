import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  cardBodyBlocks,
  type ReminderPreviewSource,
} from './reminderPreview.js'

const medication: ReminderPreviewSource = {
  title: 'Morning meds',
  type: 'MEDICATION',
  typeData: {
    medications: [
      { name: 'Metformin', quantity: 500, unit: 'mg' },
      { name: 'Ramipril', quantity: 5, unit: 'mg' },
    ],
  },
  details: 'With breakfast',
}

const texts = (mode: 'full' | 'short' | 'hidden') =>
  cardBodyBlocks(medication, mode).map((block) => [block.text, block.clamped])

test('in full, a medication card keeps its usual one-line body', () => {
  assert.deepEqual(texts('full'), [
    ['Metformin 500 mg, Ramipril 5 mg · With breakfast', false],
  ])
})

test('cut short, the medicines stay whole and only the details are clamped', () => {
  assert.deepEqual(texts('short'), [
    ['Metformin 500 mg, Ramipril 5 mg', false],
    ['With breakfast', true],
  ])
})

test('hidden details still leave the medicines on the card', () => {
  assert.deepEqual(texts('hidden'), [
    ['Metformin 500 mg, Ramipril 5 mg', false],
  ])
})

test('a plain reminder hides or clamps only its details', () => {
  const plain: ReminderPreviewSource = {
    title: 'Call the plumber',
    type: 'NONE',
    typeData: {},
    details: 'The upstairs tap is still dripping.',
  }
  assert.deepEqual(cardBodyBlocks(plain, 'hidden'), [])
  assert.deepEqual(cardBodyBlocks(plain, 'short'), [
    { text: 'The upstairs tap is still dripping.', clamped: true },
  ])
})
