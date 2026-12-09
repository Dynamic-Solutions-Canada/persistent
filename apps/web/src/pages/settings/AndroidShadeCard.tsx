/**
 * The Android app's default notification-shade prominence. Changing it updates
 * the native default and re-posts live notifications at once.
 */
import { useTranslation } from 'react-i18next'
import Card from '@mui/joy/Card'
import FormControl from '@mui/joy/FormControl'
import FormLabel from '@mui/joy/FormLabel'
import Option from '@mui/joy/Option'
import Select from '@mui/joy/Select'
import Typography from '@mui/joy/Typography'
import { tr } from '../../localization/i18n.js'
import { useSettings } from '../../settings/useSettings.js'
import { AlarmPlugin } from '../../native/alarmBridge.js'

export function AndroidShadeCard() {
  useTranslation()
  const { shadeProminence, setShadeProminence } = useSettings()

  function changeShadeProminence(value: 'NORMAL' | 'MINIMIZED') {
    setShadeProminence(value)
    // Update the native default + re-post any live notifications immediately.
    void AlarmPlugin.setDefaultShadeProminence({
      minimized: value === 'MINIMIZED',
    }).catch(() => {})
  }

  return (
    <Card variant="outlined">
      <Typography level="title-sm">{tr('Notification shade')}</Typography>
      <FormControl>
        <FormLabel>{tr('Default prominence')}</FormLabel>
        <Select
          value={shadeProminence}
          onChange={(_e, value) => value && changeShadeProminence(value)}
        >
          <Option value="NORMAL">{tr('Normal')}</Option>
          <Option value="MINIMIZED">{tr('Minimized')}</Option>
        </Select>
      </FormControl>
      <Typography level="body-xs">
        {tr(
          "Where reminders sit in the Android notification shade by default. Minimized tucks them into the collapsed section at the bottom with no pop-up banner. This is visual only, it doesn't change the sound, and a reminder can override it. Escalations always stay prominent.",
        )}
      </Typography>
    </Card>
  )
}
