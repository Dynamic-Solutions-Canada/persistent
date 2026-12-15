/**
 * Tells someone, once, that this device keeps a different clock from their
 * account's time zone.
 *
 * Reminders follow the account's zone on every device, and each device shows
 * them on its own clock. So a phone in Toronto on a Lagos account shows a
 * 2:36 PM reminder as 8:36 AM, which is right but surprising. This explains it
 * and points at the setting; it never changes the zone itself.
 *
 * The answer is remembered for the zone this device is in, so it stays gone
 * here and comes back only if the device is later somewhere new.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import Alert from '@mui/joy/Alert'
import Box from '@mui/joy/Box'
import Button from '@mui/joy/Button'
import Stack from '@mui/joy/Stack'
import Typography from '@mui/joy/Typography'
import PublicIcon from '@mui/icons-material/Public'
import { useAccountTimeZone } from '../lib/accountTimeZone.js'
import { formatTimeZoneName } from '../lib/datetime.js'
import { TIME_ZONE_NOTICE_SEEN_KEY } from '../lib/deviceStorage.js'
import { deviceTimeZone } from '../lib/zonedTime.js'
import { SETTINGS_PAGE } from '../pages/settings/settingsRoutes.js'
import { tr } from '../localization/i18n.js'

/** The notice at the top of the signed-in shell; renders nothing when the clocks agree or it was seen. */
export function TimeZoneNotice() {
  useTranslation()
  const navigate = useNavigate()
  const { zone, differsFromDevice } = useAccountTimeZone()
  const [seenIn, setSeenIn] = useState<string | null>(() => {
    try {
      return localStorage.getItem(TIME_ZONE_NOTICE_SEEN_KEY)
    } catch {
      return null
    }
  })

  const deviceZone = deviceTimeZone()
  if (!zone || !differsFromDevice || seenIn === deviceZone) return null

  /** Do not show this again while the device stays in this zone. */
  function dismiss(): void {
    setSeenIn(deviceZone)
    try {
      localStorage.setItem(TIME_ZONE_NOTICE_SEEN_KEY, deviceZone)
    } catch {
      // Storage may be unavailable; dismiss for this session without blocking the app.
    }
  }

  return (
    <Alert
      color="primary"
      variant="soft"
      startDecorator={<PublicIcon />}
      sx={{ mb: 2, alignItems: 'flex-start' }}
    >
      <Box>
        <Typography level="title-sm">{tr('time-zone.notice-title')}</Typography>
        <Typography level="body-sm" sx={{ mt: 0.5 }}>
          {tr('time-zone.notice-body', { zone: formatTimeZoneName(zone) })}
        </Typography>
        <Stack
          direction="row"
          spacing={1}
          flexWrap="wrap"
          useFlexGap
          sx={{ mt: 1 }}
        >
          {/* Soft, never solid: this must not outrank Done (ui-conventions). */}
          <Button size="sm" variant="soft" color="primary" onClick={dismiss}>
            {tr('Got it')}
          </Button>
          <Button
            size="sm"
            variant="plain"
            color="neutral"
            onClick={() => {
              dismiss()
              void navigate(SETTINGS_PAGE.account)
            }}
          >
            {tr('time-zone.change')}
          </Button>
        </Stack>
      </Box>
    </Alert>
  )
}
