/**
 * Nudges toward the native apps. The title-bar button is a web-only app chooser,
 * while one permanently dismissible banner adapts to its host: Android
 * promotes the desktop apps, the Windows and Linux hosts promote Android, and an
 * ordinary browser presents all three. This keeps the cross-device story visible without advertising the app the
 * user is already running. The macOS and iOS apps show no banner (`appPromotion.ts`).
 */
import { useTranslation } from 'react-i18next'
import { tr } from '../localization/i18n.js'
import { useState } from 'react'
import Button from '@mui/joy/Button'
import Alert from '@mui/joy/Alert'
import Box from '@mui/joy/Box'
import IconButton from '@mui/joy/IconButton'
import Typography from '@mui/joy/Typography'
import AndroidIcon from '@mui/icons-material/Android'
import CloseIcon from '@mui/icons-material/Close'
import DevicesRoundedIcon from '@mui/icons-material/DevicesRounded'
import WindowRoundedIcon from '@mui/icons-material/WindowRounded'
import { isNative, nativePlatform } from '../native/alarmBridge.js'
import { desktopPlatform, isDesktopHost } from '../native/desktopBridge.js'
import {
  APP_PROMO_DISMISSED_KEY,
  getNativeAppsPromotion,
  type NativeAppsPromoHost,
} from './appPromotion.js'
import { NativeAppButtons } from './NativeAppButtons.js'
import { NativeAppsDialog } from './NativeAppsDialog.js'

/** Identify the surface so the banner does not promote the app already in use. */
function currentPromoHost(): NativeAppsPromoHost {
  const native = nativePlatform()
  if (native) return native
  if (isDesktopHost()) return desktopPlatform() ?? 'web'
  return 'web'
}

export function GetTheAppButton() {
  useTranslation()
  const [dialogOpen, setDialogOpen] = useState(false)
  if (isNative() || isDesktopHost()) return null
  return (
    <>
      <Button
        size="sm"
        variant="soft"
        color="primary"
        startDecorator={<DevicesRoundedIcon />}
        onClick={() => setDialogOpen(true)}
      >
        {tr('Get the app')}
      </Button>
      <NativeAppsDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
      />
    </>
  )
}

export function NativeAppsPromoBanner() {
  useTranslation()
  const [hidden, setHidden] = useState(
    () => localStorage.getItem(APP_PROMO_DISMISSED_KEY) === '1',
  )
  if (hidden) return null

  const promotion = getNativeAppsPromotion(currentPromoHost())
  if (!promotion) return null
  let icon = <DevicesRoundedIcon />

  if (!promotion.showAndroid) {
    icon = <WindowRoundedIcon />
  } else if (!promotion.showWindows) {
    icon = <AndroidIcon />
  }

  return (
    <Alert
      color="primary"
      variant="soft"
      startDecorator={icon}
      endDecorator={
        <IconButton
          variant="plain"
          color="neutral"
          size="sm"
          aria-label={tr('Dismiss app notice')}
          onClick={() => {
            localStorage.setItem(APP_PROMO_DISMISSED_KEY, '1')
            setHidden(true)
          }}
        >
          <CloseIcon />
        </IconButton>
      }
      sx={{ mb: 2, alignItems: 'flex-start' }}
    >
      <Box>
        <Typography level="title-sm">{tr(promotion.title)}</Typography>
        <Typography level="body-sm" sx={{ mt: 0.5 }}>
          {tr(promotion.description)}
        </Typography>
        <Box sx={{ mt: 1 }}>
          <NativeAppButtons
            showAndroid={promotion.showAndroid}
            showWindows={promotion.showWindows}
            showLinux={promotion.showLinux}
          />
        </Box>
      </Box>
    </Alert>
  )
}
