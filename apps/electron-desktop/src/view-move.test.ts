import assert from 'node:assert/strict'
import { test } from 'node:test'

import { moveView } from './view-move.js'

/** Run one move and return its steps in the order they ran. */
function order(previousHiddenLast: boolean): string[] {
  const steps: string[] = []
  const step = (name: string) => () => void steps.push(name)
  moveView(
    {
      detach: step('detach'),
      hidePrevious: step('hide previous'),
      attach: step('attach'),
      present: step('present'),
    },
    previousHiddenLast,
  )
  return steps
}

test('the new window is shown with the page before the old one hides, so the page never blanks', () => {
  assert.deepEqual(order(true), [
    'detach',
    'attach',
    'present',
    'hide previous',
  ])
})

test('a platform without that need keeps hiding the old window first', () => {
  assert.deepEqual(order(false), [
    'detach',
    'hide previous',
    'attach',
    'present',
  ])
})
