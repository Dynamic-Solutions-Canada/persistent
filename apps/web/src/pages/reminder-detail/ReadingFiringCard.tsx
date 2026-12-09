/**
 * One live firing in the reading view: its checklist (for a to-do) on the dialog
 * itself, then a card holding only status, time and Snooze/Done
 * (`components/FiringCardFooter.tsx`).
 * Owners and recipients get the same card; a recipient's firing already carries
 * their own snooze and escalation state from the active feed.
 */
import { useTranslation, Trans } from 'react-i18next'
import { tr } from '../../localization/i18n.js'
import Box from '@mui/joy/Box'
import Stack from '@mui/joy/Stack'
import Card from '@mui/joy/Card'
import Typography from '@mui/joy/Typography'
import {
  doneNeedsConfirm,
  uncheckedTodoCount,
  type Occurrence,
} from '@persistent/shared'
import {
  useAckOccurrence,
  useSilenceOccurrence,
} from '../../data/occurrences.js'
import { formatWhen, type TimeFormat } from '../../lib/datetime.js'
import {
  firingTone,
  firingWhenLabel,
  readingFiringCard,
} from '../../lib/firingTone.js'
import { isUnscheduledFiring } from '../../lib/occurrenceSchedule.js'
import { FiringStatusChip } from '../../components/FiringStatusChip.js'
import { FiringCardFooter } from '../../components/FiringCardFooter.js'
import { OccurrenceActions } from '../../components/OccurrenceActions.js'
import { ReminderChecklist } from '../../components/ReminderChecklist.js'
import type { ReadingAccess } from './readingAccess.js'

export function ReadingFiringCard({
  access,
  occurrence,
  inDialog,
  timeFormat,
  onSnooze,
}: {
  access: ReadingAccess
  occurrence: Occurrence
  /** In the reading dialog, whose inset the checklist's handles hang into. */
  inDialog: boolean
  timeFormat: TimeFormat
  onSnooze: () => void
}) {
  useTranslation()
  const ack = useAckOccurrence()
  const silence = useSilenceOccurrence()
  const { reminder } = access
  // Same treatment as the list card, from the same helper: only an escalation
  // shouts, and "Due" is used only where it's honest.
  const snoozedUntil = (firing: Occurrence) =>
    firing.snoozedUntil
      ? formatWhen(firing.snoozedUntil, timeFormat, access.timeZone)
      : ''
  const { orphaned, color, variant, doneLabel } = firingTone(
    reminder,
    occurrence,
  )

  return (
    <Stack spacing={1}>
      {/* The checklist is the reminder's content, so it sits on the dialog like
          a body would; only the firing's own row gets the card below. */}
      {reminder.type === 'TODO' && (
        <Box>
          <ReminderChecklist
            reminder={reminder}
            isNote={false}
            firing={occurrence}
            editable={access.canEdit}
            actionable={access.canTick}
            hangControls={inDialog}
          />
        </Box>
      )}
      <Card size="sm" {...readingFiringCard({ color, variant })}>
        {orphaned && (
          <Typography level="body-xs" sx={{ color: 'text.tertiary' }}>
            {tr(
              "Notified you before this reminder was rescheduled. Clearing it won't affect the new schedule.",
            )}
          </Typography>
        )}
        {/* Status, time and actions: the part of a firing that is acted on. */}
        <FiringCardFooter
          status={
            <FiringStatusChip reminder={reminder} occurrence={occurrence} />
          }
          when={firingWhenLabel(
            {
              scheduledFor: occurrence.scheduledFor,
              unscheduled: isUnscheduledFiring(reminder),
            },
            timeFormat,
            access.timeZone,
          )}
          note={
            occurrence.status === 'SNOOZED' &&
            occurrence.snoozedUntil && (
              <Typography level="body-xs" color="primary">
                {access.received ? (
                  // A recipient's snooze is theirs alone; say so on a shared one.
                  <Trans
                    i18nKey={'Until <v0/> (for you)'}
                    components={{ v0: <>{snoozedUntil(occurrence)}</> }}
                  />
                ) : (
                  <Trans
                    i18nKey={'Until <v0/>'}
                    components={{ v0: <>{snoozedUntil(occurrence)}</> }}
                  />
                )}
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
              confirm={doneNeedsConfirm(reminder, occurrence.checkedItemIds)}
              onDone={() => ack.mutate({ id: occurrence.id, arg: undefined })}
              doneLoading={ack.isPending}
              onSnooze={onSnooze}
              onSilence={() =>
                silence.mutate({ id: occurrence.id, arg: undefined })
              }
              silenceLoading={silence.isPending}
            />
          }
        />
      </Card>
    </Stack>
  )
}
