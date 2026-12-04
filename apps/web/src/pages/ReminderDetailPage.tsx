/**
 * Single-reminder detail: a reading view with focused title and note-body edits,
 * plus active occurrences' Done / Snooze / De-escalate actions. This is where a
 * **notification tap** lands, and where History links — editing is one step away,
 * behind the Edit button, so the common case (confirm / snooze a nag) is front and
 * center and the large tabbed form isn't in the way.
 *
 * In-app list taps present this content in a dialog. Notification links continue
 * to use the route so they can open directly from outside the app.
 *
 * Every active occurrence of the reminder is confirmed independently (a reminder
 * with several times of day can have more than one pending at once), mirroring the
 * attention cards on the main list.
 *
 * The schedule is a quiet line beneath the title. Active firings follow the body,
 * so a notification tap brings the item and its actions into view together.
 */
import { useTranslation, Trans } from 'react-i18next'
import { tr } from '../localization/i18n.js'
import { useState } from 'react'
import { Link as RouterLink, useParams } from 'react-router-dom'
import Stack from '@mui/joy/Stack'
import Box from '@mui/joy/Box'
import Card from '@mui/joy/Card'
import Typography from '@mui/joy/Typography'
import Button from '@mui/joy/Button'
import Chip from '@mui/joy/Chip'
import ScheduleIcon from '@mui/icons-material/Schedule'
import EditIcon from '@mui/icons-material/Edit'
import ShareIcon from '@mui/icons-material/Share'
import ArrowBackIcon from '@mui/icons-material/ArrowBack'
import {
  formatMedications,
  reminderBodyText,
  isTimeless,
  todoItems,
  uncheckedTodoCount,
} from '@persistent/shared'
import { useReminders, useUpdateReminderContent } from '../data/reminders.js'
import {
  useActiveOccurrences,
  useAckOccurrence,
  useSnoozeOccurrence,
  useSilenceOccurrence,
} from '../data/occurrences.js'
import { reminderScheduleLine } from '../lib/scheduleSummary.js'
import { formatWhen } from '../lib/datetime.js'
import { reminderNextFire } from '../lib/schedule-preview.js'

import { useSettings } from '../settings/useSettings.js'
import { TypeIcon } from '../components/ReminderIcons.js'
import { FiringStatusChip } from '../components/FiringStatusChip.js'
import {
  firingTone,
  firingWhenLabel,
  readingFiringCard,
} from '../lib/firingTone.js'
import { compareFirings } from '../lib/firingOrder.js'
import { isUnscheduledFiring } from '../lib/occurrenceSchedule.js'
import { OccurrenceActions } from '../components/OccurrenceActions.js'
import { FiringCardFooter } from '../components/FiringCardFooter.js'
import { ReminderChecklist } from '../components/ReminderChecklist.js'
import { SnoozeDialog } from '../components/SnoozeDialog.js'
import { ReminderSharing } from '../components/ReminderSharing.js'
import { ShareCountChip } from '../components/ShareCountChip.js'
import { PullToRefresh } from '../components/PullToRefresh.js'
import { InlineReminderText } from '../components/InlineReminderText.js'
import { useReceivedShares } from '../data/shares.js'
import { SharedReminderPage } from './SharedReminderPage.js'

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
  const ack = useAckOccurrence()
  const snooze = useSnoozeOccurrence()
  const silence = useSilenceOccurrence()
  const updateContent = useUpdateReminderContent()
  const { timeFormat } = useSettings()
  const [snoozeFor, setSnoozeFor] = useState<string | null>(null)
  const [shareOpen, setShareOpen] = useState(false)

  const reminder = reminders.data?.find((r) => r.id === id)
  const shared = received.data?.some((item) => item.id === id)

  if (!reminder && shared)
    return (
      <SharedReminderPage reminderId={id} onClose={onClose} onEdit={onEdit} />
    )

  // The reminder may still be loading (deep link from a notification) or gone.
  if (!reminder) {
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

  // The checklist is rendered as real checkboxes per firing below, so the header
  // body drops the bulleted copy reminderBodyText builds for notifications. The
  // editor saves no details on a checklist, so this is normally empty.
  const items = reminder.type === 'TODO' ? todoItems(reminder.typeData) : []
  const canEditNoteBody = Boolean(
    onClose && reminder.schedule.kind === 'never' && reminder.type !== 'TODO',
  )
  let body =
    items.length > 0 ? (reminder.details ?? '') : reminderBodyText(reminder)
  if (canEditNoteBody) {
    body =
      reminder.type === 'MEDICATION' ? formatMedications(reminder.typeData) : ''
  }
  const next = reminderNextFire(reminder)
  // A timeless reminder (a note, or "no date or time") gets no schedule line.
  // When there is one, the body sits further below it so the two don't read as
  // one block of text.
  const showScheduleLine = !isTimeless(reminder.schedule.kind)
  const bodyGap = showScheduleLine ? 1.5 : 0.5
  // Each pending occurrence gets its own action block, ordered as on the main
  // list — escalations first, then most recently fired (`lib/firingOrder.ts`).
  const occurrences = (active.data ?? [])
    .filter((o) => o.reminderId === reminder.id)
    .sort(compareFirings)

  const content = (
    <>
      <Stack spacing={2}>
        {!onClose && (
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
                  reminder.shareCount + reminder.invitationCount > 0 ? (
                    <ShareCountChip
                      count={reminder.shareCount + reminder.invitationCount}
                    />
                  ) : undefined
                }
                onClick={() => setShareOpen(true)}
              >
                {tr('Share')}
              </Button>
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
            </Stack>
          </Stack>
        )}

        <Box>
          <Stack direction="row" spacing={1} alignItems="center">
            <TypeIcon type={reminder.type} />
            {onClose ? (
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
          {/* A timeless reminder (a note, or "no date or time") has no schedule
              worth a line; its firing card says when it was created instead. */}
          {showScheduleLine && (
            // The clock marks this as schedule metadata, apart from the body.
            <Typography
              level="body-xs"
              startDecorator={<ScheduleIcon sx={{ fontSize: 14 }} />}
              sx={{ mt: 0.5, color: 'text.tertiary' }}
            >
              {reminderScheduleLine(reminder, timeFormat)}
              {next && reminder.schedule.kind !== 'once'
                ? tr(' · Next: {{v0}}', { v0: formatWhen(next, timeFormat) })
                : ''}
            </Typography>
          )}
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
            {occurrences.map((occurrence) => {
              // Same treatment as the list card, from the same helper: only an
              // escalation shouts, and "Due" is used only where it's honest.
              const { orphaned, color, variant, doneLabel } = firingTone(
                reminder,
                occurrence,
              )
              return (
                <Card
                  key={occurrence.id}
                  size="sm"
                  {...readingFiringCard(
                    { color, variant },
                    occurrences.length === 1,
                  )}
                >
                  {orphaned && (
                    <Typography level="body-xs" sx={{ color: 'text.tertiary' }}>
                      {tr(
                        "Notified you before this reminder was rescheduled. Clearing it won't affect the new schedule.",
                      )}
                    </Typography>
                  )}
                  {reminder.type === 'TODO' && (
                    <Box>
                      <ReminderChecklist
                        reminder={reminder}
                        isNote={false}
                        firing={occurrence}
                      />
                    </Box>
                  )}
                  {/* Status, time and actions close the card on one row, after
                      the reminder's content. */}
                  <FiringCardFooter
                    status={
                      <FiringStatusChip
                        reminder={reminder}
                        occurrence={occurrence}
                      />
                    }
                    when={firingWhenLabel(
                      {
                        scheduledFor: occurrence.scheduledFor,
                        unscheduled: isUnscheduledFiring(reminder),
                        createdAt: reminder.createdAt,
                      },
                      timeFormat,
                    )}
                    note={
                      occurrence.status === 'SNOOZED' &&
                      occurrence.snoozedUntil && (
                        <Typography level="body-xs" color="primary">
                          <Trans
                            i18nKey={'Until <v0/>'}
                            components={{
                              v0: (
                                <>
                                  {formatWhen(
                                    occurrence.snoozedUntil,
                                    timeFormat,
                                  )}
                                </>
                              ),
                            }}
                          />
                        </Typography>
                      )
                    }
                    actions={
                      <OccurrenceActions
                        occurrence={occurrence}
                        doneLabel={doneLabel}
                        itemsLeft={uncheckedTodoCount(
                          reminder,
                          occurrence.checkedItemIds,
                        )}
                        onDone={() =>
                          ack.mutate({ id: occurrence.id, arg: undefined })
                        }
                        doneLoading={ack.isPending}
                        onSnooze={() => setSnoozeFor(occurrence.id)}
                        onSilence={() =>
                          silence.mutate({ id: occurrence.id, arg: undefined })
                        }
                        silenceLoading={silence.isPending}
                      />
                    }
                  />
                </Card>
              )
            })}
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
              isNote={reminder.schedule.kind === 'never'}
            />
            {reminder.schedule.kind !== 'never' && (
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
      />
    </>
  )

  return onClose ? (
    content
  ) : (
    <PullToRefresh
      onRefresh={() => Promise.all([reminders.refetch(), active.refetch()])}
    >
      {content}
    </PullToRefresh>
  )
}
