/** Full-content note previews that open a reading dialog on tap. */
import { useTranslation } from 'react-i18next'
import { tr } from '../localization/i18n.js'
import Stack from '@mui/joy/Stack'
import Chip from '@mui/joy/Chip'
import type { ReactNode } from 'react'
import type { NoteItem } from '../data/lists.js'
import type { ItemGroup } from '../lib/listArrange.js'
import { GroupedList } from './GroupedList.js'
import { SectionHeading } from './SectionHeading.js'
import { useReminderDialogs } from './reminderDialogContext.js'
import { ReminderPreviewCard } from './ReminderPreviewCard.js'
import { sharingState } from './sharingState.js'

/**
 * The Notes heading and its note cards. Search passes plain `notes`; the Notes
 * screen passes the arranged `groups`, its Sort & filter `action` and the
 * filters' `notice`.
 */
export function NotesSection({
  notes,
  groups,
  action,
  notice,
}: {
  notes: readonly NoteItem[]
  groups?: readonly ItemGroup<NoteItem>[]
  action?: ReactNode
  notice?: ReactNode
}) {
  useTranslation()
  const dialogs = useReminderDialogs()
  if (notes.length === 0) return null

  return (
    <Stack spacing={1.5}>
      <SectionHeading
        title={tr('Notes')}
        subtitle={tr('Things to keep and read. Notes never notify you.')}
        action={action}
      />
      {notice}
      <GroupedList
        groups={groups ?? [{ key: 'all', label: null, items: [...notes] }]}
        renderItem={({ reminder, received }) => (
          <ReminderPreviewCard
            key={reminder.id}
            reminder={reminder}
            note
            onOpen={() => dialogs.view(reminder.id)}
            checkedItemIds={reminder.checkedItemIds}
            sharing={received ? 'shared' : sharingState(reminder)}
            status={
              !reminder.active ? (
                <Chip size="sm" color="neutral" variant="outlined">
                  {tr('paused')}
                </Chip>
              ) : undefined
            }
          />
        )}
      />
    </Stack>
  )
}
