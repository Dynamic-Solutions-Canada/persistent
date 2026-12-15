/** A due reminder preview. All actions live in its reading dialog. */
import { useTranslation, Trans } from 'react-i18next'
import Typography from '@mui/joy/Typography'
import SnoozeIcon from '@mui/icons-material/Snooze'
import type { Occurrence, Reminder } from '@persistent/shared'
import { formatWhen, type TimeFormat } from '../lib/datetime.js'
import { FiringStatusChip } from './FiringStatusChip.js'
import { firingTone, firingWhenLabel } from '../lib/firingTone.js'
import { isUnscheduledFiring } from '../lib/occurrenceSchedule.js'
import { repeatRule } from '../lib/scheduleSummary.js'
import { tr } from '../localization/i18n.js'
import { useReminderDialogs } from './reminderDialogContext.js'
import { ReminderPreviewCard } from './ReminderPreviewCard.js'
import { useAccountTimeZone } from '../lib/accountTimeZone.js'
import { sharingState } from './sharingState.js'

export function AttentionReminderCard({
  reminder,
  occurrence,
  timeFormat,
  received,
}: {
  reminder: Reminder
  occurrence: Occurrence
  timeFormat: TimeFormat
  received?: boolean
}) {
  useTranslation()
  const dialogs = useReminderDialogs()
  const { color, variant } = firingTone(reminder, occurrence)
  // A repeating reminder is marked so it reads apart from a one-off (issue #39). A
  // rule whose clock times are in another zone than this device's (a shared
  // one's owner, or an account kept in another zone) gets the plain label.
  const accountZone = useAccountTimeZone()
  const rule = repeatRule(reminder.schedule, timeFormat, reminder.startDate)
  const plainRule = received || accountZone.differsFromDevice
  const repeats = rule ? (plainRule ? tr('Repeat') : rule) : undefined
  return (
    <ReminderPreviewCard
      reminder={reminder}
      onOpen={() => dialogs.view(reminder.id)}
      color={color}
      variant={variant}
      status={<FiringStatusChip reminder={reminder} occurrence={occurrence} />}
      sharing={received ? 'shared' : sharingState(reminder)}
      checkedItemIds={occurrence.checkedItemIds}
      when={
        firingWhenLabel(
          {
            scheduledFor: occurrence.scheduledFor,
            unscheduled: isUnscheduledFiring(reminder),
          },
          timeFormat,
        ) ?? undefined
      }
      repeats={repeats}
      afterWhen={
        occurrence.status === 'SNOOZED' && occurrence.snoozedUntil ? (
          <Typography
            level="body-xs"
            color="primary"
            startDecorator={<SnoozeIcon sx={{ fontSize: 14 }} />}
          >
            <Trans
              i18nKey={'Snoozed until <v0/>'}
              components={{
                v0: <>{formatWhen(occurrence.snoozedUntil, timeFormat)}</>,
              }}
            />
          </Typography>
        ) : undefined
      }
    />
  )
}
