/**
 * Settings > Account (`/settings/account`): the signed-in account, its time zone, then passkeys,
 * the AI assistants connected to the account, the data download and, last and apart, account deletion.
 *
 * Native hosts open `/settings#export`; the Settings index forwards that here
 * with the same anchor, and `AccountExportSection` scrolls itself into view.
 */
import { useTranslation } from 'react-i18next'
import Card from '@mui/joy/Card'
import { tr } from '../../localization/i18n.js'
import { AccountSettingsCard } from '../../components/AccountSettingsCard.js'
import { TimeZoneSection } from '../../components/TimeZoneSection.js'
import { PasskeysSection } from '../../components/PasskeysSection.js'
import { ConnectedAppsSection } from '../../components/ConnectedAppsSection.js'
import { AccountExportSection } from '../../components/AccountExportSection.js'
import { DeleteAccountSection } from '../../components/DeleteAccountSection.js'
import { SettingsSubpage } from './SettingsSubpage.js'

export function AccountPage() {
  useTranslation()

  return (
    <SettingsSubpage
      title={tr('Account')}
      subtitle={tr('settings.account-subtitle')}
    >
      <AccountSettingsCard />
      <Card variant="outlined">
        <TimeZoneSection />
      </Card>
      <Card variant="outlined">
        <PasskeysSection />
      </Card>
      <Card variant="outlined">
        <ConnectedAppsSection />
      </Card>
      <Card variant="outlined">
        <AccountExportSection />
      </Card>
      {/* Keep the irreversible action at the bottom, apart from everyday controls. */}
      <Card variant="outlined">
        <DeleteAccountSection />
      </Card>
    </SettingsSubpage>
  )
}
