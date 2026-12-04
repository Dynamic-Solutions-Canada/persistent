/**
 * One past firing on History (and in Search's History section): its status,
 * when it was due, and for a checklist how far it got. Opens that exact firing.
 */
import { useTranslation } from 'react-i18next'
import { todoItems, todoProgress, type Occurrence } from '@persistent/shared'
import { formatWhen, type TimeFormat } from '../lib/datetime.js'
import { ReminderPreviewCard } from './ReminderPreviewCard.js'
import { StatusChip } from './ReminderIcons.js'
import { useReminderDialogs } from './reminderDialogContext.js'
import type { SharingState } from './sharingState.js'

/** "3 of 5 checked" for a checklist firing; undefined for other types. */
function checklistProgress(occurrence: Occurrence): string | undefined {
  if (occurrence.reminder.type !== 'TODO') return undefined
  const { done, total } = todoProgress(
    todoItems(occurrence.reminder.typeData),
    occurrence.checkedItemIds,
  )
  return total > 0 ? `${done} of ${total} checked` : undefined
}

export function HistoryOccurrenceCard({
  occurrence,
  sharing,
  timeFormat,
  timeZone,
}: {
  occurrence: Occurrence
  sharing: SharingState
  timeFormat: TimeFormat
  timeZone?: string
}) {
  useTranslation()
  const dialogs = useReminderDialogs()
  return (
    <ReminderPreviewCard
      reminder={occurrence.reminder}
      sharing={sharing}
      onOpen={() => dialogs.view(occurrence.reminderId, occurrence)}
      status={<StatusChip status={occurrence.status} />}
      checkedItemIds={occurrence.checkedItemIds}
      when={formatWhen(occurrence.scheduledFor, timeFormat, timeZone)}
      secondary={checklistProgress(occurrence)}
    />
  )
}
