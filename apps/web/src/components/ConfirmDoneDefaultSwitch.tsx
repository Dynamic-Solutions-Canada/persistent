/**
 * The account's default for a new reminder's "Confirm before marking done"
 * (`User.confirmDoneDefault`). Account-wide rather than a device setting, so a
 * reminder made on any device, or by a connected assistant, starts the same way.
 * It only seeds new reminders: each reminder keeps its own setting afterwards.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import FormControl from '@mui/joy/FormControl'
import FormLabel from '@mui/joy/FormLabel'
import FormHelperText from '@mui/joy/FormHelperText'
import Stack from '@mui/joy/Stack'
import Switch from '@mui/joy/Switch'
import { extractErrorMessage } from '../localization/errorMessage.js'
import { useAuth } from '../auth/useAuth.js'
import { apiFetch } from '../lib/apiClient.js'
import { notify } from '../lib/toast.js'
import { tr } from '../localization/i18n.js'

export function ConfirmDoneDefaultSwitch() {
  useTranslation()
  const { user, offline, refreshSession } = useAuth()
  const [busy, setBusy] = useState(false)

  /** Save the choice to the account, then reload the profile that shows it. */
  async function save(confirmDoneDefault: boolean): Promise<void> {
    setBusy(true)
    try {
      await apiFetch('/api/auth/preferences', {
        method: 'PATCH',
        body: JSON.stringify({ confirmDoneDefault }),
      })
      await refreshSession()
    } catch (error) {
      notify(
        extractErrorMessage(error, tr('Could not save this setting.')),
        'danger',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <Stack spacing={0.5}>
      <FormControl
        orientation="horizontal"
        sx={{ justifyContent: 'space-between', alignItems: 'center' }}
      >
        <FormLabel>{tr('Confirm Done on new reminders')}</FormLabel>
        <Switch
          // Absent on a profile saved by an older server, which means on.
          checked={user?.confirmDoneDefault ?? true}
          disabled={offline || busy}
          onChange={(event) => void save(event.target.checked)}
        />
      </FormControl>
      <FormHelperText>
        {tr(
          'Whether a new reminder starts by asking you to confirm Done. Each reminder has its own setting on its Notifications tab, and existing reminders keep theirs.',
        )}
      </FormHelperText>
    </Stack>
  )
}
