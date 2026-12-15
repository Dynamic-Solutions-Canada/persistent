/**
 * The reading view's heading: type icon, title (editable in the dialog when the
 * viewer may edit), a paused chip, who shared it, which AI assistant added it
 * (docs/agent-access-architecture.md), and the schedule line.
 *
 * In the dialog the heading stays at its edge while the contents below are inset
 * (`lib/readingDialogInset.ts`). A timeless reminder (a note, or "no date or
 * time") gets no schedule line; its firing card says when it was created.
 */
import type { ReactNode } from 'react'
import { useTranslation, Trans } from 'react-i18next'
import { tr } from '../../localization/i18n.js'
import Box from '@mui/joy/Box'
import Stack from '@mui/joy/Stack'
import Chip from '@mui/joy/Chip'
import Typography from '@mui/joy/Typography'
import ScheduleIcon from '@mui/icons-material/Schedule'
import { isTimeless } from '@persistent/shared'
import { useUpdateReminderContent } from '../../data/reminders.js'
import { reminderScheduleLine } from '../../lib/scheduleSummary.js'
import {
  formatTimeZoneName,
  formatWhen,
  type TimeFormat,
} from '../../lib/datetime.js'
import { reminderNextFire } from '../../lib/schedule-preview.js'
import { useAccountTimeZone } from '../../lib/accountTimeZone.js'
import { readingHeadingOutdent } from '../../lib/readingDialogInset.js'
import {
  TITLE_TYPE_ICON_SIZE,
  TypeIcon,
} from '../../components/ReminderIcons.js'
import { InlineReminderText } from '../../components/InlineReminderText.js'
import type { ReadingAccess } from './readingAccess.js'

export function ReadingHeading({
  access,
  inDialog,
  timeFormat,
}: {
  access: ReadingAccess
  /** Shown in the reading dialog (editable title, outdented heading). */
  inDialog: boolean
  timeFormat: TimeFormat
}) {
  useTranslation()
  const updateContent = useUpdateReminderContent()
  const { reminder, received } = access
  const outdent = inDialog ? readingHeadingOutdent : undefined

  return (
    <Box sx={outdent}>
      <Stack direction="row" spacing={1} alignItems="center">
        <TypeIcon
          type={reminder.type}
          note={reminder.schedule.kind === 'never'}
        />
        {inDialog && access.canEdit ? (
          <InlineReminderText
            kind="title"
            text={reminder.title}
            onSave={(title, expectedText) =>
              updateContent.mutateAsync({
                id: reminder.id,
                arg: { title, expectedText },
              })
            }
          />
        ) : (
          <Typography level="title-lg" sx={{ minWidth: 0 }}>
            {reminder.title}
          </Typography>
        )}
        {!reminder.active && (
          <Chip size="sm" color="neutral" variant="outlined">
            {tr('paused')}
          </Chip>
        )}
      </Stack>
      {received && (
        <Typography level="body-sm" sx={{ mt: 0.5, color: 'text.tertiary' }}>
          <Trans
            i18nKey={'Shared by <v0/>'}
            components={{ v0: <>{received.ownerName}</> }}
          />
        </Typography>
      )}
      {reminder.createdByAgent && (
        <Typography level="body-sm" sx={{ mt: 0.5, color: 'text.tertiary' }}>
          {tr('Added by {{v0}}', { v0: reminder.createdByAgent })}
        </Typography>
      )}
      <ScheduleLine access={access} timeFormat={timeFormat} />
    </Box>
  )
}

/**
 * The schedule as quiet metadata, marked with a clock. An owned reminder shows
 * its recurrence, whose times are the account zone's (named when this device
 * keeps a different clock), and its next time on this device's clock. A
 * received one shows only the server's next time on this device's clock,
 * because the recurrence's times are in the owner's zone and would read wrongly
 * for someone elsewhere.
 */
function ScheduleLine({
  access,
  timeFormat,
}: {
  access: ReadingAccess
  timeFormat: TimeFormat
}) {
  const { reminder, received } = access
  const accountZone = useAccountTimeZone()
  if (isTimeless(reminder.schedule.kind)) return null

  let text: ReactNode
  if (received) {
    if (!received.nextScheduledFor) return null
    text = (
      <Trans
        i18nKey={'Next notification for you: <v0/> (your time zone)'}
        components={{
          v0: <>{formatWhen(received.nextScheduledFor, timeFormat)}</>,
        }}
      />
    )
  } else {
    // The rule's clock times are the account zone's; its next time is worked
    // out there and shown on this device's clock.
    const next = reminderNextFire(reminder, new Date(), accountZone.zone)
    // A one-time rule already names its only date and time, so repeating it as
    // the next one says nothing new, unless this device's clock reads differently.
    const showNext =
      reminder.schedule.kind !== 'once' || accountZone.differsFromDevice
    text = (
      <>
        {reminderScheduleLine(reminder, timeFormat)}
        {accountZone.differsFromDevice && accountZone.zone
          ? ` · ${formatTimeZoneName(accountZone.zone)}`
          : ''}
        {next && showNext
          ? tr(' · Next: {{v0}}', { v0: formatWhen(next, timeFormat) })
          : ''}
      </>
    )
  }

  // Regular weight and a step dimmer than tertiary text: it is metadata and must
  // not compete with the reminder's own text below it. The clock sits centred in
  // a column as wide as the title's type icon, with the same gap, so the two
  // icons and the two lines of text line up.
  return (
    <Stack
      direction="row"
      spacing={1}
      alignItems="center"
      sx={{ mt: 0.5, color: 'neutral.500' }}
    >
      <Box
        sx={{
          width: TITLE_TYPE_ICON_SIZE,
          flexShrink: 0,
          display: 'flex',
          justifyContent: 'center',
        }}
      >
        <ScheduleIcon sx={{ fontSize: 14, color: 'inherit' }} />
      </Box>
      <Typography
        level="body-xs"
        sx={{ color: 'inherit', fontWeight: 400, minWidth: 0 }}
      >
        {text}
      </Typography>
    </Stack>
  )
}
