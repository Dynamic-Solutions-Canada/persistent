/**
 * The status chip on a firing that needs attention, and the card tone that goes
 * with it. Shared by the reminders list and the reminder detail view so both
 * describe the same firing the same way.
 *
 * "Due" is only honest when the reminder actually had a moment to be due at. Two
 * cases don't, and they want opposite treatments:
 *
 * - **Orphaned** — fired before a reschedule moved the reminder's window past it
 *   (see `occurrenceSchedule.ts`). Reads as "Unconfirmed": the label is carrying
 *   real information, because a firing the current schedule doesn't cover
 *   otherwise looks like a bug, and this is what tells the user it needs clearing.
 * - **Unscheduled** (`none`) — fired on creation because the user asked to be
 *   reminded, not because a deadline arrived. This one gets **no chip at all**.
 *   There is no second state for it to be in: an unscheduled firing is either
 *   nagging (and the card's own Done/Snooze say so) or confirmed and gone. A chip
 *   that is a constant is decoration, and "Unconfirmed" reads as a warning about
 *   a reminder that is behaving exactly as asked.
 *
 * A snoozed or escalated unscheduled firing still gets its real chip — those are
 * genuine states worth showing. Only the FIRED case is the constant.
 *
 * A due Alarm reminder says **Ringing** instead of Due: it is the one making noise.
 */
import { useTranslation } from 'react-i18next'
import { tr } from '../localization/i18n.js'
import Chip from '@mui/joy/Chip'
import HistoryIcon from '@mui/icons-material/History'
import AlarmIcon from '@mui/icons-material/Alarm'
import type { Occurrence, Reminder } from '@persistent/shared'
import {
  isOutsideReminderWindow,
  isUnscheduledFiring,
} from '../lib/occurrenceSchedule.js'
import { isRingingAlarm } from '../lib/firingTone.js'
import { StatusChip } from './ReminderIcons.js'

export function FiringStatusChip({
  reminder,
  occurrence,
}: {
  reminder: Reminder
  occurrence: Occurrence
}) {
  useTranslation()
  if (isOutsideReminderWindow(reminder, occurrence)) {
    return (
      <Chip
        size="sm"
        variant="soft"
        color="neutral"
        startDecorator={<HistoryIcon sx={{ fontSize: 14 }} />}
      >
        {tr('Unconfirmed')}
      </Chip>
    )
  }
  // An Alarm reminder that is due is ringing on the user's devices right now; "Due"
  // would read the same as a quiet reminder and hide which one is making the noise.
  if (isRingingAlarm(reminder, occurrence)) {
    return (
      <Chip
        size="sm"
        variant="soft"
        color="danger"
        startDecorator={<AlarmIcon sx={{ fontSize: 16 }} />}
      >
        {tr('Ringing')}
      </Chip>
    )
  }
  if (isUnscheduledFiring(reminder) && occurrence.status === 'FIRED')
    return null
  return <StatusChip status={occurrence.status} />
}
