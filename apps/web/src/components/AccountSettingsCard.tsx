/**
 * The Account card on Settings: who is signed in, sign-out, email language, and
 * links to Shared with me and to the Manage account page (passkeys, connected
 * apps, data download, deletion), which keep Settings short.
 */
import { useTranslation, Trans } from 'react-i18next'
import { tr } from '../localization/i18n.js'
import { Link as RouterLink } from 'react-router-dom'
import Card from '@mui/joy/Card'
import Stack from '@mui/joy/Stack'
import Typography from '@mui/joy/Typography'
import Button from '@mui/joy/Button'
import Link from '@mui/joy/Link'
import { EmailLanguageSelect } from '../localization/EmailLanguageSelect.js'
import { useAuth } from '../auth/useAuth.js'
import { ACCOUNT_PAGE_PATH } from '../pages/AccountPage.js'

export function AccountSettingsCard() {
  useTranslation()
  const { user, logout } = useAuth()

  return (
    <Card variant="outlined">
      <Stack spacing={1.5}>
        <Typography level="title-sm">{tr('Account')}</Typography>
        <Typography level="body-sm">{user?.email}</Typography>
        <Typography level="body-xs">
          <Trans
            i18nKey={'Time zone: <v0/>'}
            components={{ v0: <>{user?.timeZone}</> }}
          />
        </Typography>
        <Link component={RouterLink} to="/settings/shared">
          {tr('Shared with me')}
        </Link>
        <Link component={RouterLink} to={ACCOUNT_PAGE_PATH}>
          {tr('Passkeys, connected apps and your data')}
        </Link>
        <Button
          variant="soft"
          color="danger"
          onClick={() => void logout()}
          sx={{ alignSelf: 'flex-start' }}
        >
          {tr('Sign out')}
        </Button>
        <EmailLanguageSelect />
      </Stack>
    </Card>
  )
}
