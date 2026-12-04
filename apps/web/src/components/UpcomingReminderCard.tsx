/**
 * One reminder on Upcoming (and in Search's Upcoming section): its next firing,
 * the recurrence for an owned repeating reminder, and a paused chip.
 *
 * No status chip: `lastOccurrence` here is always a past firing, in practice
 * always ACKNOWLEDGED, so it would be a constant "Done" beside a line giving the
 * next fire time. The card is about what is coming; History is for the past.
 */
import { useTranslation } from 'react-i18next'
import { tr } from '../localization/i18n.js'
import Chip from '@mui/joy/Chip'
import type { UpcomingItem } from '../data/lists.js'
import { formatWhen, type TimeFormat } from '../lib/datetime.js'
import { scheduleSummary } from '../lib/scheduleSummary.js'
import { ReminderPreviewCard } from './ReminderPreviewCard.js'
import { useReminderDialogs } from './reminderDialogContext.js'
import { sharingState } from './sharingState.js'

export function UpcomingReminderCard({
  item,
  timeFormat,
  accountTimeZone,
}: {
  item: UpcomingItem
  timeFormat: TimeFormat
  /** The viewer's account zone, used for a received reminder's times. */
  accountTimeZone?: string
}) {
  useTranslation()
  const dialogs = useReminderDialogs()
  const { reminder, next, received } = item
  const isRepeating = reminder.schedule.kind !== 'once'
  const when = next
    ? formatWhen(next, timeFormat, received ? accountTimeZone : undefined)
    : reminder.active
      ? tr('No upcoming notification')
      : undefined

  return (
    <ReminderPreviewCard
      reminder={reminder}
      sharing={received ? 'shared' : sharingState(reminder)}
      onOpen={() => dialogs.view(reminder.id)}
      when={when}
      // A received recurrence is in the owner's zone, so only owned ones show it.
      secondary={
        isRepeating && !received
          ? scheduleSummary(reminder.schedule, timeFormat)
          : undefined
      }
      status={
        !reminder.active ? (
          <Chip size="sm" color="neutral" variant="outlined">
            {tr('paused')}
          </Chip>
        ) : undefined
      }
    />
  )
}
