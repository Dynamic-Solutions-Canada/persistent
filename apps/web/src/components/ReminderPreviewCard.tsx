/** Shared card layout for Current, Upcoming, and Notes reminder previews. */
import type { ComponentProps, ReactNode } from 'react'
import Card from '@mui/joy/Card'
import Stack from '@mui/joy/Stack'
import Typography from '@mui/joy/Typography'
import RepeatIcon from '@mui/icons-material/Repeat'
import ScheduleIcon from '@mui/icons-material/Schedule'

import {
  TITLE_TEXT_INSET,
  TITLE_TYPE_ICON_SIZE,
  TypeIcon,
} from './ReminderIcons.js'
import { ChecklistPreview } from './ChecklistPreview.js'
import {
  cardBodyBlocks,
  type ReminderPreviewSource,
} from '../lib/reminderPreview.js'
import { reminderCardHover } from './reminderCardHover.js'
import { SharingChip } from './SharingChip.js'
import type { SharingState } from './sharingState.js'
import { userTextSx } from './userTextSx.js'
import { useSettings } from '../settings/useSettings.js'

/** The card is one button; its status and checklist rows are visual content. */
export function ReminderPreviewCard({
  reminder,
  note = false,
  onOpen,
  status,
  sharing,
  when,
  repeats,
  afterWhen,
  secondary,
  checkedItemIds,
  color,
  variant = 'outlined',
}: {
  reminder: ReminderPreviewSource
  /** The card shows a note, so a plain one gets the note icon, not a bell. */
  note?: boolean
  onOpen: () => void
  status?: ReactNode
  sharing?: SharingState
  when?: string
  /**
   * The reminder repeats: a small repeat icon follows the time, labelled with this
   * text (its rule, or a plain "Repeat" when the rule can't be shown).
   */
  repeats?: string
  afterWhen?: ReactNode
  secondary?: string
  checkedItemIds?: readonly string[]
  color?: ComponentProps<typeof Card>['color']
  variant?: ComponentProps<typeof Card>['variant']
}) {
  const { cardDetails } = useSettings()
  // What shows under the title follows the Details in lists setting (#41).
  const bodyBlocks = cardBodyBlocks(reminder, cardDetails)

  return (
    <Card
      component="button"
      type="button"
      onClick={onOpen}
      color={color}
      variant={variant}
      size="sm"
      sx={{
        width: '100%',
        textAlign: 'left',
        cursor: 'pointer',
        ...reminderCardHover,
      }}
    >
      <Stack direction="row" spacing={1} alignItems="flex-start">
        <TypeIcon
          type={reminder.type}
          note={note}
          size={TITLE_TYPE_ICON_SIZE}
        />
        <Typography
          level="title-sm"
          sx={{ flex: 1, minWidth: 0, ...userTextSx }}
        >
          {reminder.title}
        </Typography>
        {(status || sharing) && (
          <Stack
            direction="row"
            spacing={0.5}
            alignItems="center"
            flexWrap="wrap"
            useFlexGap
          >
            {status}
            <SharingChip state={sharing} />
          </Stack>
        )}
      </Stack>
      {/* The body and checklist line up with the title's text, not its icon,
          so the icon marks the card and the content reads as one column.
          Hidden when empty so it adds no gap to a title-only card. */}
      <Stack
        sx={{
          pl: `${TITLE_TEXT_INSET}px`,
          gap: 'var(--Card-gap)',
          '&:empty': { display: 'none' },
        }}
      >
        {bodyBlocks.map((block, index) => (
          <Typography
            key={index}
            level="body-sm"
            sx={{
              ...userTextSx,
              ...(block.clamped ? shortDetailsSx : {}),
              color: 'text.secondary',
            }}
          >
            {block.text}
          </Typography>
        ))}
        <ChecklistPreview reminder={reminder} checkedItemIds={checkedItemIds} />
      </Stack>
      {/* The time is metadata: dim, regular weight and marked with a clock, at
          the card's edge so it closes the card rather than reading as the
          body's last line. */}
      {when && (
        <Typography
          level="body-xs"
          startDecorator={
            <ScheduleIcon sx={{ fontSize: 14, color: 'inherit' }} />
          }
          endDecorator={
            repeats ? (
              <RepeatIcon
                titleAccess={repeats}
                sx={{ fontSize: 14, color: 'inherit' }}
              />
            ) : undefined
          }
          sx={{ color: 'neutral.500', fontWeight: 400 }}
        >
          {when}
        </Typography>
      )}
      {afterWhen}
      {secondary && (
        <Typography
          level="body-xs"
          sx={{ color: 'neutral.500', fontWeight: 400 }}
        >
          {secondary}
        </Typography>
      )}
    </Card>
  )
}

/** How many lines of Details a card shows when the setting cuts them short. */
const SHORT_DETAILS_LINES = 3

/** Cuts a block of Details text to [SHORT_DETAILS_LINES], ending in an ellipsis. */
const shortDetailsSx = {
  display: '-webkit-box',
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: SHORT_DETAILS_LINES,
  overflow: 'hidden',
} as const
