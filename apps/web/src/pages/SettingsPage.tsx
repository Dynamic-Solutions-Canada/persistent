/**
 * The Settings tab: a short index of rows, each opening one grouped page
 * (`pages/settings/`), so the tab fits on one screen instead of a long scroll of
 * cards. Pages are grouped so none holds a single control.
 *
 * Every host adds its own settings to the shared pages rather than putting them
 * somewhere of its own: Android's sounds and shade prominence, and the desktop
 * tray apps' notifications, startup and window settings, all on This device. One
 * Settings screen per product, whichever host is showing it. Browser
 * notifications are deliberately unsupported, so a plain browser has no This
 * device row.
 */
import { useTranslation } from 'react-i18next'
import { useEffect } from 'react'
import { Link as RouterLink, useLocation, useNavigate } from 'react-router-dom'
import Button from '@mui/joy/Button'
import Stack from '@mui/joy/Stack'
import NotificationsRoundedIcon from '@mui/icons-material/NotificationsRounded'
import PaletteRoundedIcon from '@mui/icons-material/PaletteRounded'
import DevicesRoundedIcon from '@mui/icons-material/DevicesRounded'
import AccountCircleRoundedIcon from '@mui/icons-material/AccountCircleRounded'
import AppsRoundedIcon from '@mui/icons-material/AppsRounded'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'
import { tr } from '../localization/i18n.js'
import { useAuth } from '../auth/useAuth.js'
import { SectionHeading } from '../components/SectionHeading.js'
import {
  NavigationRow,
  NavigationRowList,
} from '../components/NavigationRow.js'
import { useAppVersion } from '../native/useAppVersion.js'
import { deviceSettingsDescription } from './settings/deviceSettings.js'
import { EXPORT_ANCHOR, SETTINGS_PAGE } from './settings/settingsRoutes.js'

export function SettingsPage() {
  useTranslation()
  const { user } = useAuth()
  const version = useAppVersion()
  const location = useLocation()
  const navigate = useNavigate()
  const deviceDescription = deviceSettingsDescription()

  // Native hosts open `/settings#export` (their link allow-lists name that exact
  // URL); the data download lives on the Account page.
  useEffect(() => {
    if (location.hash === `#${EXPORT_ANCHOR}`) {
      void navigate(`${SETTINGS_PAGE.account}#${EXPORT_ANCHOR}`, {
        replace: true,
      })
    }
  }, [location.hash, navigate])

  return (
    <Stack spacing={1.5}>
      {/* No subtitle: each row says what its page holds, and which rows appear
          depends on the host. */}
      <SectionHeading title={tr('Settings')} />

      {user?.isAdmin && (
        <Button component={RouterLink} to="/admin" variant="outlined">
          {tr('Administration')}
        </Button>
      )}

      <NavigationRowList>
        <NavigationRow
          to={SETTINGS_PAGE.reminders}
          icon={<NotificationsRoundedIcon />}
          title={tr('Reminders')}
          description={tr('settings.reminders-subtitle')}
        />
        <NavigationRow
          to={SETTINGS_PAGE.appearance}
          icon={<PaletteRoundedIcon />}
          title={tr('Language and appearance')}
          description={tr('Language, formats and theme')}
        />
        {deviceDescription && (
          <NavigationRow
            to={SETTINGS_PAGE.device}
            icon={<DevicesRoundedIcon />}
            title={tr('This device')}
            description={deviceDescription}
          />
        )}
        <NavigationRow
          to={SETTINGS_PAGE.account}
          icon={<AccountCircleRoundedIcon />}
          title={tr('Account')}
          description={user?.email}
        />
        <NavigationRow
          to={SETTINGS_PAGE.apps}
          icon={<AppsRoundedIcon />}
          title={tr('Apps')}
          description={tr(
            'Persistent on your other devices, and our other apps',
          )}
        />
        <NavigationRow
          to={SETTINGS_PAGE.about}
          icon={<InfoOutlinedIcon />}
          title={tr('About')}
          description={tr('Version {{v0}}, help, privacy and support', {
            v0: version,
          })}
        />
      </NavigationRowList>
    </Stack>
  )
}
