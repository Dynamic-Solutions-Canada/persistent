/**
 * The first card on Settings > Account: who is signed in, the account's time
 * zone, Shared with me, sign-out, email language and the new-reminder Done
 * confirmation default. Passkeys, the data download
 * and deletion follow it as their own cards (`pages/settings/AccountPage.tsx`).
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
import { ConfirmDoneDefaultSwitch } from './ConfirmDoneDefaultSwitch.js'
import { useAuth } from '../auth/useAuth.js'
import { SHARED_WITH_ME_PATH } from '../pages/settings/settingsRoutes.js'

export function AccountSettingsCard() {
  useTranslation()
  const { user, logout } = useAuth()

  return (
    <Card variant="outlined">
      <Stack spacing={1.5}>
        <Typography level="title-sm">{user?.email}</Typography>
        <Typography level="body-xs">
          <Trans
            i18nKey={'Time zone: <v0/>'}
            components={{ v0: <>{user?.timeZone}</> }}
          />
        </Typography>
        <Link component={RouterLink} to={SHARED_WITH_ME_PATH}>
          {tr('Shared with me')}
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
        <ConfirmDoneDefaultSwitch />
      </Stack>
    </Card>
  )
}
