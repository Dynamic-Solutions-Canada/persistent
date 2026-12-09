/**
 * The De-escalate / Snooze / Done action row for an active occurrence. Done is a two-step confirm (arm "Confirm
 * done" / "Not yet") so a stray tap can't complete a nagging reminder by accident,
 * unless this person turned the confirmation off for the reminder (`confirm`).
 * Shown in the reminder reading view, with the full reminder at hand.
 * ("De-escalate" is the user-facing label for the silence action; it shows only on
 * escalations.)
 *
 * Done keeps its visible label while Snooze uses an icon with an accessible name.
 * Done and its confirmation carry a checkmark so they read as "complete this
 * reminder", not as the "finished here, close" Done many apps put on a sheet. On
 * a checklist with unticked items the confirmation also says how many are left,
 * which is the cue that catches a tap meant to close the dialog.
 * Editing the reminder lives in the reading dialog footer.
 */
import { useTranslation } from 'react-i18next'
import { tr } from '../localization/i18n.js'
import { useState } from 'react'
import Stack from '@mui/joy/Stack'
import Button from '@mui/joy/Button'
import IconButton from '@mui/joy/IconButton'
import SnoozeIcon from '@mui/icons-material/Snooze'
import CheckIcon from '@mui/icons-material/Check'
import type { Occurrence } from '@persistent/shared'

/**
 * How long after one single-tap Done another is ignored, on any firing.
 *
 * Completing a firing removes its card, and the next firing's Done slides under
 * the same finger. With the confirmation on, a second tap only arms that one;
 * with it off, a double tap would complete two firings, the second unseen. Long
 * enough to swallow a double tap, short enough to go unnoticed when working
 * through a list on purpose. The full-screen alarm guards the same way
 * (docs/notification-behavior.md §1).
 */
const SINGLE_TAP_GUARD_MS = 1000

/** When the last single-tap Done was accepted, shared by every action row. */
let lastSingleTapDoneAt = 0

/**
 * Run `onDone` for a Done that completes on its first tap, unless it lands
 * within the guard window of the previous one.
 */
function singleTapDone(onDone: () => void): void {
  const now = Date.now()
  if (now - lastSingleTapDoneAt < SINGLE_TAP_GUARD_MS) return
  lastSingleTapDoneAt = now
  onDone()
}

export function OccurrenceActions({
  occurrence,
  onDone,
  doneLoading,
  onSnooze,
  onSilence,
  silenceLoading,
  doneLabel = 'Done',
  itemsLeft = 0,
  confirm = true,
}: {
  occurrence: Pick<Occurrence, 'status'> & {
    reminder: Pick<Occurrence['reminder'], 'title'>
  }
  onDone: () => void
  doneLoading: boolean
  onSnooze: () => void
  onSilence: () => void
  silenceLoading: boolean
  /**
   * Verb for the terminal action. 'Clear' on an occurrence the reminder's schedule
   * no longer covers, where "Done" would claim the user completed something the
   * reminder has already moved on from. Same acknowledge either way.
   */
  doneLabel?: 'Done' | 'Clear'
  /** Unticked checklist items on this firing; shown on the confirmation when above 0. */
  itemsLeft?: number
  /**
   * Whether Done arms a confirmation instead of completing on the first tap.
   * Pass `doneNeedsConfirm`'s answer, which already keeps the confirmation for a
   * checklist with items left.
   */
  confirm?: boolean
}) {
  useTranslation()
  const [confirming, setConfirming] = useState(false)
  return (
    // Fill the phone row, but keep actions compact beside the metadata on wider screens.
    // Confirmation keeps the same row and never completes anything on the first tap.
    <Stack
      direction={{ xs: 'column', sm: 'row' }}
      spacing={1}
      sx={{ width: { xs: '100%', sm: 'auto' }, flexShrink: 0 }}
    >
      <Stack direction="row" spacing={1} alignItems="stretch">
        {confirming ? (
          <>
            <Button
              variant="outlined"
              color="neutral"
              sx={{ flex: { xs: 1, sm: '0 0 auto' }, minHeight: 44 }}
              disabled={doneLoading}
              onClick={() => setConfirming(false)}
            >
              {tr('Not yet')}
            </Button>
            <Button
              color="success"
              sx={{ flex: { xs: 1, sm: '0 0 auto' }, minHeight: 44 }}
              startDecorator={<CheckIcon />}
              loading={doneLoading}
              onClick={onDone}
            >
              {confirmLabel(doneLabel, itemsLeft)}
            </Button>
          </>
        ) : (
          <>
            <IconButton
              variant="outlined"
              color="neutral"
              aria-label={tr('Snooze {{v0}}', {
                v0: occurrence.reminder.title,
              })}
              title={tr('Snooze')}
              onClick={onSnooze}
              sx={{ minWidth: 44, minHeight: 44 }}
            >
              <SnoozeIcon />
            </IconButton>
            <Button
              color="success"
              sx={{ flex: { xs: 1, sm: '0 0 auto' }, minHeight: 44 }}
              startDecorator={<CheckIcon />}
              loading={!confirm && doneLoading}
              onClick={
                confirm
                  ? () => setConfirming(true)
                  : () => singleTapDone(onDone)
              }
            >
              {tr(doneLabel)}
            </Button>
          </>
        )}
      </Stack>
      {/* Keep the secondary action below on phones and before Snooze/Done on wider screens. */}
      {!confirming && occurrence.status === 'ESCALATED' && (
        <Button
          variant="outlined"
          color="warning"
          loading={silenceLoading}
          onClick={onSilence}
          sx={{ minHeight: 44, order: { sm: -1 } }}
        >
          {tr('De-escalate')}
        </Button>
      )}
    </Stack>
  )
}

/**
 * The second-step label. "Clear" never counts items: it acknowledges a firing the
 * schedule has moved past, so there is nothing to have finished.
 */
function confirmLabel(doneLabel: 'Done' | 'Clear', itemsLeft: number): string {
  if (doneLabel === 'Clear') return tr('Confirm clear')
  if (itemsLeft > 0) return tr('confirm-done.items-left', { count: itemsLeft })
  return tr('Confirm done')
}
