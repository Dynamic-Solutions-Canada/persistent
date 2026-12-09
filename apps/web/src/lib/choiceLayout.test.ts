import assert from 'node:assert/strict'
import { test } from 'node:test'
import { balancedColumns } from './choiceLayout.js'

test('equal buttons wrap into the most even rows, never a lone button', () => {
  // Everything fits: one row.
  assert.equal(balancedColumns(5, 6), 5)
  // 4 fit per line: 3 + 2, not 4 + 1.
  assert.equal(balancedColumns(5, 4), 3)
  // 3 fit per line: also 3 + 2.
  assert.equal(balancedColumns(5, 3), 3)
  // 2 fit per line: 2 + 2 + 1 is the best three rows can do.
  assert.equal(balancedColumns(5, 2), 2)
  // Nothing fits (a label wider than the row): one per line.
  assert.equal(balancedColumns(5, 0), 1)
  // 7 buttons, 5 per line: 4 + 3.
  assert.equal(balancedColumns(7, 5), 4)
})
