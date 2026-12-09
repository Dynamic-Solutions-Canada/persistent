/**
 * Layout arithmetic for `components/ChoiceRow.tsx`, kept apart from the
 * component so it can be tested without a DOM.
 */

/**
 * How many columns lay `count` equal buttons out in the fewest, most even rows,
 * given how many fit on one line. 5 buttons, 3 per line: 2 rows of 3, so the
 * second row has 2. 5 buttons, 4 per line: still 2 rows, also 3 + 2.
 */
export function balancedColumns(count: number, fitPerRow: number): number {
  if (count <= 0) return 1
  const perRow = Math.max(1, Math.min(fitPerRow, count))
  const rows = Math.ceil(count / perRow)
  return Math.ceil(count / rows)
}
