/**
 * Single-reminder detail: a reading view with focused title and note-body edits,
 * plus active occurrences' Done / Snooze / De-escalate actions. This is where a
 * **notification tap** lands, and where History links — editing is one step away,
 * behind the Edit button, so the common case (confirm / snooze a nag) is front and
 * center and the large tabbed form isn't in the way.
 *
 * Owned and shared reminders render through this one view. What differs (who may
 * edit or tick, the "Shared by" line, which time zone and schedule line to show)
 * is decided once in `reminder-detail/readingAccess.ts`, so a change to the
 * reading view reaches both. A shared reminder's firings come from the same active
 * feed, already carrying the recipient's own snooze and escalation state.
 *
 * In-app list taps present this content in a dialog. Notification links continue
 * to use the route so they can open directly from outside the app.
 *
 * Every active occurrence of the reminder is confirmed independently (a reminder
 * with several times of day can have more than one pending at once), mirroring the
 * attention cards on the main list.
 */
import { useTranslation } from 'react-i18next'
import { tr } from '../localization/i18n.js'
import { useState } from 'react'
import { Link as RouterLink, useParams } from 'react-router-dom'
import Stack from '@mui/joy/Stack'
import Box from '@mui/joy/Box'
import Card from '@mui/joy/Card'
import Typography from '@mui/joy/Typography'
import Button from '@mui/joy/Button'
import EditIcon from '@mui/icons-material/Edit'
import ShareIcon from '@mui/icons-material/Share'
import ArrowBackIcon from '@mui/icons-material/ArrowBack'
import {
  formatMedications,
  isTimeless,
  reminderBodyText,
  todoItems,
} from '@persistent/shared'
import { useReminders, useUpdateReminderContent } from '../data/reminders.js'
import {
  useActiveOccurrences,
  useSnoozeOccurrence,
} from '../data/occurrences.js'
import { useReceivedShares } from '../data/shares.js'
import { useSettings } from '../settings/useSettings.js'
import { useAuth } from '../auth/useAuth.js'
import { compareFirings } from '../lib/firingOrder.js'
import { ReminderChecklist } from '../components/ReminderChecklist.js'
import { SnoozeDialog } from '../components/SnoozeDialog.js'
import { ReminderSharing } from '../components/ReminderSharing.js'
import { ShareCountChip } from '../components/ShareCountChip.js'
import { PullToRefresh } from '../components/PullToRefresh.js'
import { InlineReminderText } from '../components/InlineReminderText.js'
import { readingAccess } from './reminder-detail/readingAccess.js'
import { ReadingHeading } from './reminder-detail/ReadingHeading.js'
import { ReadingFiringCard } from './reminder-detail/ReadingFiringCard.js'

export function ReminderDetailPage({
  reminderId,
  onClose,
  onEdit,
}: {
  reminderId?: string
  onClose?: () => void
  onEdit?: () => void
} = {}) {
  useTranslation()
  const { id: routeId } = useParams()
  const id = reminderId ?? routeId
  const reminders = useReminders()
  const received = useReceivedShares()
  const active = useActiveOccurrences()
  const snooze = useSnoozeOccurrence()
  const updateContent = useUpdateReminderContent()
  const { timeFormat } = useSettings()
  const { user } = useAuth()
  const [snoozeFor, setSnoozeFor] = useState<string | null>(null)
  const [shareOpen, setShareOpen] = useState(false)
  const inDialog = Boolean(onClose)

  const access = readingAccess(
    id,
    reminders.data,
    received.data,
    user?.timeZone,
  )

  // The reminder may still be loading (deep link from a notification), deleted,
  // or no longer shared with this person.
  if (!access) {
    return (
      <Stack spacing={2}>
        {reminders.isLoading || received.isLoading ? (
          <Typography level="body-sm">{tr('Loading…')}</Typography>
        ) : (
          <>
            <Typography level="body-sm">{tr('Reminder not found.')}</Typography>
            <Button
              component={RouterLink}
              to="/"
              variant="outlined"
              sx={{ alignSelf: 'flex-start' }}
            >
              {tr('Back to reminders')}
            </Button>
          </>
        )}
      </Stack>
    )
  }

  const { reminder } = access
  // The checklist is rendered as real checkboxes per firing below, so the header
  // body drops the bulleted copy reminderBodyText builds for notifications. The
  // editor saves no details on a checklist, so this is normally empty.
  const items = reminder.type === 'TODO' ? todoItems(reminder.typeData) : []
  const isNote = reminder.schedule.kind === 'never'
  const canEditNoteBody = inDialog && access.canEdit && isNote && !items.length
  let body =
    items.length > 0 ? (reminder.details ?? '') : reminderBodyText(reminder)
  if (canEditNoteBody) {
    body =
      reminder.type === 'MEDICATION' ? formatMedications(reminder.typeData) : ''
  }
  // When a schedule line sits under the title, the body sits further below it so
  // the two don't read as one block of text.
  const bodyGap = isTimeless(reminder.schedule.kind) ? 0.5 : 1.5
  // Each pending occurrence gets its own action block, ordered as on the main
  // list — escalations first, then most recently fired (`lib/firingOrder.ts`).
  const occurrences = (active.data ?? [])
    .filter((o) => o.reminderId === reminder.id)
    .sort(compareFirings)
  const sharingCount = access.received
    ? 0
    : reminder.shareCount + reminder.invitationCount

  const content = (
    <>
      <Stack spacing={2}>
        {!inDialog && (
          <Stack
            direction="row"
            justifyContent="space-between"
            alignItems="center"
          >
            <Button
              component={RouterLink}
              to="/"
              variant="plain"
              color="neutral"
              size="sm"
              startDecorator={<ArrowBackIcon />}
            >
              {tr('Back')}
            </Button>
            <Stack direction="row" spacing={0.5}>
              <Button
                variant="plain"
                size="sm"
                startDecorator={<ShareIcon />}
                endDecorator={
                  sharingCount > 0 ? (
                    <ShareCountChip count={sharingCount} />
                  ) : undefined
                }
                onClick={() => setShareOpen(true)}
              >
                {tr('Share')}
              </Button>
              {access.canEdit && (
                <Button
                  component={onEdit ? 'button' : RouterLink}
                  to={onEdit ? undefined : `/reminders/${reminder.id}/edit`}
                  onClick={onEdit}
                  variant="outlined"
                  size="sm"
                  startDecorator={<EditIcon />}
                >
                  {tr('Edit')}
                </Button>
              )}
            </Stack>
          </Stack>
        )}

        <Box>
          <ReadingHeading
            access={access}
            inDialog={inDialog}
            timeFormat={timeFormat}
          />
          {body && (
            // pre-wrap: details are authored in a multi-line textarea, so the line
            // breaks the user typed are part of the content and must survive here.
            <Typography
              level="body-sm"
              sx={{ mt: bodyGap, whiteSpace: 'pre-wrap' }}
            >
              {body}
            </Typography>
          )}
          {canEditNoteBody && (
            <Box sx={{ mt: bodyGap }}>
              <InlineReminderText
                kind="body"
                text={reminder.details ?? ''}
                onSave={(details, expectedText) =>
                  updateContent.mutateAsync({
                    id: reminder.id,
                    arg: { details: details || null, expectedText },
                  })
                }
              />
            </Box>
          )}
        </Box>

        {occurrences.length > 0 && (
          <Stack spacing={1.5}>
            {occurrences.map((occurrence) => (
              <ReadingFiringCard
                key={occurrence.id}
                access={access}
                occurrence={occurrence}
                inDialog={inDialog}
                timeFormat={timeFormat}
                onSnooze={() => setSnoozeFor(occurrence.id)}
              />
            ))}
          </Stack>
        )}

        {/* A kept note owns its own ticks. A scheduled reminder with no live
            firing only shows the checklist definition. */}
        {reminder.type === 'TODO' && occurrences.length === 0 && (
          <Card
            variant="plain"
            sx={{ p: 0, bgcolor: 'transparent', boxShadow: 'none' }}
          >
            <Typography level="title-sm">{tr('Checklist')}</Typography>
            <ReminderChecklist
              reminder={reminder}
              isNote={isNote}
              editable={access.canEdit}
              actionable={access.canTick}
              hangControls={inDialog}
            />
            {!isNote && (
              <Typography level="body-xs" sx={{ color: 'text.tertiary' }}>
                {tr('Ticked off each time this reminder notifies you.')}
              </Typography>
            )}
          </Card>
        )}
      </Stack>

      <SnoozeDialog
        open={snoozeFor !== null}
        busy={snooze.isPending}
        onClose={() => setSnoozeFor(null)}
        onSnooze={(minutes) => {
          if (snoozeFor) snooze.mutate({ id: snoozeFor, arg: minutes })
          setSnoozeFor(null)
        }}
      />
      <ReminderSharing
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        reminderId={reminder.id}
        subject={isNote ? 'note' : 'reminder'}
      />
    </>
  )

  return inDialog ? (
    content
  ) : (
    <PullToRefresh
      onRefresh={() =>
        Promise.all([reminders.refetch(), received.refetch(), active.refetch()])
      }
    >
      {content}
    </PullToRefresh>
  )
}
