/**
 * One reminder on Upcoming (and in Search's Upcoming section): its next firing,
 * followed on the same line by how an owned reminder repeats ("Dec 6, 9:00 PM ·
 * Every Sun"), and a paused chip. One line, not two: the repeat rule's own time
 * only repeated the next firing's.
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
import { useAccountTimeZone } from '../lib/accountTimeZone.js'
import { repeatRule } from '../lib/scheduleSummary.js'
import { ReminderPreviewCard } from './ReminderPreviewCard.js'
import { useReminderDialogs } from './reminderDialogContext.js'
import { sharingState } from './sharingState.js'

export function UpcomingReminderCard({
  item,
  timeFormat,
}: {
  item: UpcomingItem
  timeFormat: TimeFormat
}) {
  useTranslation()
  const dialogs = useReminderDialogs()
  const { reminder, next, received } = item
  const accountZone = useAccountTimeZone()
  const nextTime = next
    ? formatWhen(next, timeFormat)
    : reminder.active
      ? tr('No upcoming notification')
      : undefined
  // A rule's clock times belong to its owner's zone: a received one's to the
  // owner, an owned one's to the account. Show it only where that zone keeps
  // this device's clock; the reading view names the zone otherwise.
  const repeats =
    received || accountZone.differsFromDevice
      ? null
      : repeatRule(reminder.schedule, timeFormat, reminder.startDate)
  const when = nextTime && repeats ? `${nextTime} · ${repeats}` : nextTime

  return (
    <ReminderPreviewCard
      reminder={reminder}
      sharing={received ? 'shared' : sharingState(reminder)}
      onOpen={() => dialogs.view(reminder.id)}
      when={when}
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
