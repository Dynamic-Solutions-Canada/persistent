/**
 * One past firing on History (and in Search's History section): its status,
 * when it was due, for a checklist how far it got, and which AI assistant
 * completed it, if one did. Opens that exact firing.
 */
import { useTranslation } from 'react-i18next'
import { tr } from '../localization/i18n.js'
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

/**
 * The card's quiet second line: checklist progress, and which AI assistant
 * marked the firing done when one did (docs/agent-access-architecture.md).
 */
function historyDetails(occurrence: Occurrence): string | undefined {
  const parts = [
    checklistProgress(occurrence),
    occurrence.acknowledgedByAgent
      ? tr('Completed by {{v0}}', { v0: occurrence.acknowledgedByAgent })
      : undefined,
  ].filter(Boolean)
  return parts.length > 0 ? parts.join(' · ') : undefined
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
      secondary={historyDetails(occurrence)}
    />
  )
}
