/**
 * The plain "Back to ..." button at the top of a page reached from another page,
 * such as every page the Settings index opens. One component so they cannot
 * drift apart (two had already differed in colour).
 */
import type { ReactNode } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import Button from '@mui/joy/Button'
import ArrowBackRoundedIcon from '@mui/icons-material/ArrowBackRounded'

export function ParentPageLink({
  to,
  children,
}: {
  /** The parent page's route. */
  to: string
  /** The label, such as "Back to Settings". */
  children: ReactNode
}) {
  return (
    <Button
      component={RouterLink}
      to={to}
      variant="plain"
      color="neutral"
      startDecorator={<ArrowBackRoundedIcon />}
      sx={{
        alignSelf: 'flex-start',
        // A plain button's padding inset its label from the heading below; shift
        // it out by that padding so the arrow lines up with the page's left edge
        // (the icon has its own few pixels of inset) and only the hover
        // background extends past it. An offset, not a negative margin: a Joy
        // Stack's spacing resets its children's margins.
        paddingInline: 1,
        position: 'relative',
        insetInlineStart: (theme) => theme.spacing(-0.75),
      }}
    >
      {children}
    </Button>
  )
}
