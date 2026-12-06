/**
 * Account management (`/settings/account`): passkeys, connected apps, the data
 * download and account deletion. Split out of Settings to keep that page short;
 * everyday account details and sign-out stay on Settings (AccountSettingsCard).
 *
 * Native hosts still link to `/settings#export`; SettingsPage forwards that here.
 */
import { useTranslation } from 'react-i18next'
import { Link as RouterLink } from 'react-router-dom'
import Button from '@mui/joy/Button'
import Card from '@mui/joy/Card'
import Divider from '@mui/joy/Divider'
import Stack from '@mui/joy/Stack'
import { tr } from '../localization/i18n.js'
import { useAuth } from '../auth/useAuth.js'
import { SectionHeading } from '../components/SectionHeading.js'
import { PasskeysSection } from '../components/PasskeysSection.js'
import { ConnectedAppsSection } from '../components/ConnectedAppsSection.js'
import { AccountExportSection } from '../components/AccountExportSection.js'
import { DeleteAccountSection } from '../components/DeleteAccountSection.js'

/** Where Settings links for account management. */
export const ACCOUNT_PAGE_PATH = '/settings/account'

export function AccountPage() {
  useTranslation()
  const { user } = useAuth()

  return (
    <Stack spacing={1.5}>
      <Button
        component={RouterLink}
        to="/settings"
        variant="plain"
        sx={{ alignSelf: 'flex-start' }}
      >
        {tr('Back to Settings')}
      </Button>
      <SectionHeading title={tr('Manage account')} subtitle={user?.email} />
      <Card variant="outlined">
        <Stack spacing={1.5}>
          <PasskeysSection />
          <Divider />
          <ConnectedAppsSection />
          <Divider />
          <AccountExportSection />
          {/* Keep the irreversible action at the bottom, apart from everyday controls. */}
          <Divider />
          <DeleteAccountSection />
        </Stack>
      </Card>
    </Stack>
  )
}
