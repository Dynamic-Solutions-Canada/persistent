/**
 * Settings > Reminders (`/settings/reminders`): how reminders behave and read,
 * whichever host shows them. Holds the account's default for confirming Done
 * (`ConfirmDoneDefaultSwitch`) and this device's Details in lists choice
 * (`settings/useSettings.tsx`). Their scopes differ, so the page says which is which.
 */
import { useTranslation } from 'react-i18next'
import Card from '@mui/joy/Card'
import FormControl from '@mui/joy/FormControl'
import FormLabel from '@mui/joy/FormLabel'
import Option from '@mui/joy/Option'
import Select from '@mui/joy/Select'
import Typography from '@mui/joy/Typography'
import { tr } from '../../localization/i18n.js'
import { ConfirmDoneDefaultSwitch } from '../../components/ConfirmDoneDefaultSwitch.js'
import { useSettings, type CardDetails } from '../../settings/useSettings.js'
import { SettingsSubpage } from './SettingsSubpage.js'

export function ReminderSettingsPage() {
  useTranslation()
  const { cardDetails, setCardDetails } = useSettings()

  return (
    <SettingsSubpage
      title={tr('Reminders')}
      subtitle={tr('settings.reminders-subtitle')}
    >
      <Card variant="outlined">
        <ConfirmDoneDefaultSwitch />
      </Card>
      <Card variant="outlined">
        <FormControl>
          <FormLabel>{tr('Details in lists')}</FormLabel>
          <Select<CardDetails>
            value={cardDetails}
            onChange={(_event, value) => value && setCardDetails(value)}
          >
            <Option value="full">{tr('Show in full')}</Option>
            <Option value="short">{tr('First 3 lines')}</Option>
            <Option value="hidden">{tr('Hide')}</Option>
          </Select>
        </FormControl>
        <Typography level="body-xs">
          {tr(
            "How much of each reminder's details its card shows. Opening a reminder always shows everything.",
          )}
        </Typography>
      </Card>
      <Typography level="body-xs">{tr('settings.reminders-scope')}</Typography>
    </SettingsSubpage>
  )
}
