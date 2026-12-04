/**
 * The last row of a firing card in the reading views (the owner's dialog and the
 * shared-with-me view): what state the firing is in and when, beside the actions
 * that finish it.
 *
 * Status and time share one line so the time reads with its label (the "Due"
 * chip beside "Today, 10:20 a.m."; a reminder with no date or time says "No
 * due date", since it was never due), and the row sits beside Snooze/Done on wider screens instead
 * of stacking three thin rows. On phones the actions fill the width
 * (`OccurrenceActions`), so they wrap below.
 */
import type { ReactNode } from 'react'
import Box from '@mui/joy/Box'
import Stack from '@mui/joy/Stack'
import Typography from '@mui/joy/Typography'

export function FiringCardFooter({
  status,
  when,
  note,
  actions,
}: {
  /** A status chip, or nothing when the firing has no state worth naming. */
  status?: ReactNode
  /** The firing's time line from `firingWhenLabel`; null hides it. */
  when: string | null
  /** A further line under the time, such as "Snoozed until …". */
  note?: ReactNode
  /** The action row, normally `OccurrenceActions`. */
  actions: ReactNode
}) {
  return (
    <Stack
      direction="row"
      alignItems="center"
      justifyContent="space-between"
      flexWrap="wrap"
      useFlexGap
      spacing={1}
    >
      <Stack spacing={0.5} sx={{ minWidth: 0 }}>
        <Stack
          direction="row"
          alignItems="center"
          flexWrap="wrap"
          useFlexGap
          spacing={1}
        >
          {status}
          {when && <Typography level="body-xs">{when}</Typography>}
        </Stack>
        {note}
      </Stack>
      <Box sx={{ ml: 'auto', width: { xs: '100%', sm: 'auto' } }}>
        {actions}
      </Box>
    </Stack>
  )
}
