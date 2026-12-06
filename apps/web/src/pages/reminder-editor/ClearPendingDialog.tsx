/**
 * "Clear the old notification?" prompt, shown when saving a schedule change while
 * the reminder still has a firing waiting for Done (GitHub issue #40).
 *
 * Only Done clears a firing (docs/notification-behavior.md §1), so a reschedule
 * keeps it by default; this lets the user clear it in the same step instead of
 * finding it on Current afterwards. Clearing confirms it, as the Clear a leftover
 * firing offers does, so it is recorded in History. Built on BackAwareModal so Back
 * returns to the editor without saving.
 */
import { useTranslation } from 'react-i18next'
import { tr } from '../../localization/i18n.js'
import ModalDialog from '@mui/joy/ModalDialog'
import DialogTitle from '@mui/joy/DialogTitle'
import DialogContent from '@mui/joy/DialogContent'
import Stack from '@mui/joy/Stack'
import Button from '@mui/joy/Button'
import { BackAwareModal } from '../../components/BackAwareModal.js'

export function ClearPendingDialog({
  open,
  onCancel,
  onKeep,
  onClear,
}: {
  open: boolean
  /** Back or a tap outside: return to the editor without saving. */
  onCancel: () => void
  /** Save, leaving the pending firing until Done. */
  onKeep: () => void
  /** Save, then confirm the pending firing. */
  onClear: () => void
}) {
  useTranslation()
  return (
    <BackAwareModal open={open} onClose={onCancel}>
      <ModalDialog variant="outlined">
        <DialogTitle>{tr('Clear the old notification?')}</DialogTitle>
        <DialogContent>
          {tr(
            'This reminder is still waiting for Done from its old schedule. Clear it now, or keep it until you tap Done. The new schedule applies either way.',
          )}
        </DialogContent>
        <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
          {/* Keeping leads and is the plain-Enter default: it changes nothing the
              user did not ask for, which is the app's default (§1). */}
          <Button
            variant="solid"
            onClick={onKeep}
            sx={{ flex: 1 }}
            // eslint-disable-next-line jsx-a11y/no-autofocus -- the prompt starts on its safe choice
            autoFocus
          >
            {tr('Keep it')}
          </Button>
          <Button variant="plain" color="neutral" onClick={onClear}>
            {tr('Clear it')}
          </Button>
        </Stack>
      </ModalDialog>
    </BackAwareModal>
  )
}
