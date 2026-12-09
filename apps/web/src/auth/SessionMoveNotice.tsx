/**
 * Tells an installed web app on the original address, once, that Persistent has a new
 * address. Browsers cannot migrate an installed app across sites, so it keeps working here and
 * the user reinstalls from the new address when they choose (docs/auth-architecture.md).
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import ModalDialog from '@mui/joy/ModalDialog'
import DialogTitle from '@mui/joy/DialogTitle'
import DialogContent from '@mui/joy/DialogContent'
import Button from '@mui/joy/Button'
import DialogActions from '@mui/joy/DialogActions'
import Typography from '@mui/joy/Typography'
import { tr } from '../localization/i18n.js'
import { BackAwareModal } from '../components/BackAwareModal.js'
import { MOVE_NOTICE_SEEN_KEY } from '../lib/deviceStorage.js'

/** @param target The public origin to offer, from `useSessionMove`. */
export function SessionMoveNotice({ target }: { target: string }) {
  useTranslation()
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(MOVE_NOTICE_SEEN_KEY) !== '1'
    } catch {
      return true
    }
  })

  const dismiss = () => {
    setOpen(false)
    try {
      localStorage.setItem(MOVE_NOTICE_SEEN_KEY, '1')
    } catch {
      // Storage may be unavailable; dismiss for this session without blocking the app.
    }
  }

  if (!open) return null
  return (
    <BackAwareModal open onClose={dismiss}>
      <ModalDialog>
        <DialogTitle>{tr('Persistent has a new address')}</DialogTitle>
        <DialogContent>
          <Typography>
            {tr(
              "Persistent now lives at persistent-reminders.app. This installed app keeps working, but it can't move there by itself. To switch, open the new address, install Persistent from there, then remove this one.",
            )}
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button variant="plain" color="neutral" onClick={dismiss}>
            {tr('Later')}
          </Button>
          <Button
            component="a"
            href={target}
            target="_blank"
            rel="noopener"
            onClick={dismiss}
          >
            {tr('Open the new address')}
          </Button>
        </DialogActions>
      </ModalDialog>
    </BackAwareModal>
  )
}
