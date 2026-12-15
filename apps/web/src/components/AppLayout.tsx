/**
 * App shell: a slim top bar with the title, a centered phone-width content
 * column, and a fixed bottom tab bar (Current / Upcoming / History / Settings).
 *
 * The bars carry shared safe-area padding so the app can be drawn
 * edge-to-edge on Android: the native side stops insetting the WebView, the app's
 * own background then paints under the status and gesture bars (matching whatever
 * theme is active, instead of the grey window background showing through), and
 * these paddings keep the actual controls clear of them. Native measured insets
 * cover older Android WebViews that do not expose system bars through CSS env().
 *
 * Harmless everywhere else: on desktop browsers and non-notched devices the insets
 * resolve to 0px, so this is a no-op for the PWA.
 */
import { useTranslation } from 'react-i18next'
import { tr } from '../localization/i18n.js'
import type { ReactNode } from 'react'
import { Link as RouterLink, useLocation } from 'react-router-dom'
import Box from '@mui/joy/Box'
import { safeAreaInset } from '../lib/safeArea.js'
import { bottomNavHeight } from '../lib/fixedControlSizes.js'
import Sheet from '@mui/joy/Sheet'
import Typography from '@mui/joy/Typography'
import IconButton from '@mui/joy/IconButton'
import HelpOutlineIcon from '@mui/icons-material/HelpOutline'
import SearchIcon from '@mui/icons-material/Search'
import { BottomNav } from './BottomNav.js'
import { BrandMark } from './BrandMark.js'
import { GetTheAppButton, NativeAppsPromoBanner } from './GetTheApp.js'
import { AlarmPermissionsBanner } from './AlarmPermissionsBanner.js'
import { TimeZoneNotice } from './TimeZoneNotice.js'
import { useSettings } from '../settings/useSettings.js'
import { useAppTheme } from '../settings/useAppTheme.js'
import { themeSx } from '../settings/themes.js'
import { isSettingsPath } from '../pages/settings/settingsRoutes.js'

export function AppLayout({ children }: { children: ReactNode }) {
  useTranslation()
  const { pathname } = useLocation()
  const { doodles, doodleColor } = useSettings()
  const theme = useAppTheme()
  return (
    <Box
      sx={{
        minHeight: '100dvh',
        bgcolor: 'background.body',
        ...themeSx(theme, doodles, doodleColor),
      }}
    >
      <Sheet
        variant="solid"
        sx={{
          position: 'sticky',
          top: 0,
          zIndex: 10,
          display: 'flex',
          alignItems: 'center',
          px: 2,
          py: 1.5,
          // Grow upward (and sideways, for landscape cutouts) into the system bar
          // rather than sitting under it; the Sheet's own background fills the gap.
          pt: `calc(12px + ${safeAreaInset('top')})`,
          pl: `calc(16px + ${safeAreaInset('left')})`,
          pr: `calc(16px + ${safeAreaInset('right')})`,
          bgcolor: 'background.surface',
        }}
      >
        <Box
          component={RouterLink}
          to="/"
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 1,
            textDecoration: 'none',
            color: 'inherit',
          }}
        >
          <BrandMark size={26} />
          <Typography level="title-lg">Persistent</Typography>
        </Box>
        <Box sx={{ flex: 1 }} />
        <GetTheAppButton />
        {/* Search covers every list, so it lives in the bar every screen shares.
            Plain like Help: it only navigates, so it must not outrank Done. */}
        <IconButton
          component={RouterLink}
          to="/search"
          variant="plain"
          color="neutral"
          size="sm"
          aria-label={tr('Search')}
          title={tr('Search')}
          sx={{ ml: 0.5 }}
        >
          <SearchIcon />
        </IconButton>
        <IconButton
          component={RouterLink}
          to="/help"
          variant="plain"
          color="neutral"
          size="sm"
          aria-label={tr('Help')}
          sx={{ ml: 0.5 }}
        >
          <HelpOutlineIcon />
        </IconButton>
      </Sheet>
      {/* pb leaves room for the fixed bottom nav at its measured height, which
          includes the gesture-bar inset and any wrapped label line. */}
      <Box
        sx={{
          maxWidth: 640,
          mx: 'auto',
          px: 2,
          py: 2,
          pb: `calc(${bottomNavHeight()} + 23px)`,
        }}
      >
        <AlarmPermissionsBanner />
        <TimeZoneNotice />
        {/* Settings has its own Apps page with the same downloads; there the
            banner would only push the short Settings index below the fold. */}
        {!isSettingsPath(pathname) && <NativeAppsPromoBanner />}
        {children}
      </Box>
      <BottomNav />
    </Box>
  )
}
