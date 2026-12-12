/** The menu-bar label names what is ringing without letting a long title take over the bar. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ringingLabel } from './notification-content.js'

test('the menu bar names the newest ringing reminder and counts the rest', () => {
  assert.equal(ringingLabel([]), '')
  assert.equal(ringingLabel(['Insulin']), '⏰ Insulin')
  assert.equal(
    ringingLabel(['Insulin', 'Check the oven']),
    '⏰ Check the oven +1',
  )
  const long = 'Take the long-acting evening insulin dose'
  assert.equal(ringingLabel([long]), `⏰ ${long.slice(0, 23)}…`)
})
