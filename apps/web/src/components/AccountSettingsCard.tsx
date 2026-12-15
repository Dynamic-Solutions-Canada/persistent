/**
 * The first card on Settings > Account: who is signed in, Shared with me,
 * sign-out, email language and the new-reminder Done confirmation default. The
 * time zone, passkeys, the data download and deletion follow it as their own
 * cards (`pages/settings/AccountPage.tsx`).
 */
import { useTranslation } from 'react-i18next'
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
