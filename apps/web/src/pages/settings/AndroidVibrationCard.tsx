/**
 * The Android app's switch for vibrating with reminder notifications and nags.
 * The host stores it, because the alarm service reads it while no page is open.
 * An app version without the setting always vibrates, so the card stays hidden
 * there rather than offer a switch that does nothing.
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import Card from '@mui/joy/Card'
import FormControl from '@mui/joy/FormControl'
import FormHelperText from '@mui/joy/FormHelperText'
import FormLabel from '@mui/joy/FormLabel'
import Switch from '@mui/joy/Switch'
import Typography from '@mui/joy/Typography'
import { tr } from '../../localization/i18n.js'
import { notify } from '../../lib/toast.js'
import {
  AlarmPlugin,
  type AlarmPluginPlugin,
} from '../../native/alarmBridge.js'

type VibrationBridge = Pick<
  AlarmPluginPlugin,
  'getReminderVibration' | 'setReminderVibration'
>

export function AndroidVibrationCard({
  bridge = AlarmPlugin,
}: {
  /** The host calls, replaceable in tests. */
  bridge?: VibrationBridge
}) {
  useTranslation()
  // Null until the host answers, and for good when it has no such setting.
  const [enabled, setEnabled] = useState<boolean | null>(null)

  useEffect(() => {
    let current = true

    async function load() {
      const stored = await bridge.getReminderVibration().catch(() => null)
      if (current && stored) setEnabled(stored.enabled)
    }

    void load()
    return () => {
      current = false
    }
  }, [bridge])

  if (enabled === null) return null

  /** Show the choice at once, and put the switch back if the host refuses it. */
  async function change(next: boolean) {
    setEnabled(next)
    try {
      await bridge.setReminderVibration({ enabled: next })
    } catch {
      setEnabled(!next)
      notify(tr('Could not save this setting.'), 'danger')
    }
  }

  return (
    <Card variant="outlined">
      <Typography level="title-sm">{tr('Vibration')}</Typography>
      <FormControl
        orientation="horizontal"
        sx={{ justifyContent: 'space-between', alignItems: 'center' }}
      >
        <FormLabel>{tr('Vibrate for reminders')}</FormLabel>
        <Switch
          checked={enabled}
          onChange={(event) => void change(event.target.checked)}
        />
      </FormControl>
      <FormHelperText>{tr('settings.vibration-help')}</FormHelperText>
    </Card>
  )
}
