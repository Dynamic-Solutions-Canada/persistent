/**
 * A full-width row of equal buttons: the app's pick-one choices (Repeat, When,
 * How it notifies, Escalate) and the preset rows beside them (snooze lengths,
 * nag intervals).
 *
 * Every button is the same width and the row fills its container. When the
 * buttons don't fit on one line, they wrap into rows that are as even as
 * possible (5 buttons go 3 + 2, never 4 + 1), and the buttons on a shorter last
 * row keep the same width as those above rather than stretching to fill it.
 *
 * How many fit depends on the widest label in the current language, which CSS
 * cannot know, so the row measures it: a hidden, inert copy of the buttons at
 * their natural width, re-measured whenever the row or the labels change size.
 */
import {
  Children,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import Box from '@mui/joy/Box'
import Button, { type ButtonProps } from '@mui/joy/Button'
import { balancedColumns } from '../lib/choiceLayout.js'

/** The gap between buttons, in Joy spacing units (8px each). */
const GAP = 1
const GAP_PX = GAP * 8

export function ChoiceRow({ children }: { children: ReactNode }) {
  const rowRef = useRef<HTMLDivElement>(null)
  const measureRef = useRef<HTMLDivElement>(null)
  const count = Children.toArray(children).length
  const [columns, setColumns] = useState(count)

  useLayoutEffect(() => {
    const row = rowRef.current
    const measure = measureRef.current
    if (!row || !measure) return

    /** Fit as many of the widest button as the row's width allows. */
    const update = () => {
      const widest = Math.max(
        1,
        ...Array.from(measure.children, (child) =>
          Math.ceil(child.getBoundingClientRect().width),
        ),
      )
      const fit = Math.floor((row.clientWidth + GAP_PX) / (widest + GAP_PX))
      setColumns(balancedColumns(count, fit))
    }

    // The observer reports both elements once on observe, so this also takes
    // the first measurement; it then follows resizes and language changes.
    // Test DOMs lack it; the row then keeps its single-row layout.
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(row)
    observer.observe(measure)
    return () => observer.disconnect()
  }, [count])

  return (
    <Box ref={rowRef} sx={{ position: 'relative' }}>
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
          gap: GAP,
          '& > *': { width: '100%', minWidth: 0 },
        }}
      >
        {children}
      </Box>
      {/* The measuring copy: the same buttons at their natural width, never seen,
          focused or read out. Its 0x0 clipping wrapper keeps a row of labels
          wider than the screen from making the page scroll sideways. */}
      <Box
        aria-hidden
        inert
        sx={{
          position: 'absolute',
          top: 0,
          left: 0,
          width: 0,
          height: 0,
          overflow: 'hidden',
          visibility: 'hidden',
          pointerEvents: 'none',
        }}
      >
        <Box
          ref={measureRef}
          sx={{ display: 'flex', gap: GAP, width: 'max-content' }}
        >
          {children}
        </Box>
      </Box>
    </Box>
  )
}

/**
 * One pick-one choice: solid when it is the current value, outlined otherwise.
 * Other button props (disabled, onClick) pass through.
 */
export function ChoiceButton({
  selected,
  ...props
}: Omit<ButtonProps, 'variant' | 'size'> & { selected: boolean }) {
  return (
    <Button size="sm" variant={selected ? 'solid' : 'outlined'} {...props} />
  )
}
