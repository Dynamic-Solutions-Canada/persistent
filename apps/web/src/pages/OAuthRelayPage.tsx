/**
 * Shown only when the app itself loads at an `/oauth/...` address, which the
 * server owns. That happens when a service worker from before v0.39.2 answered
 * the navigation with the app shell instead of letting the server's redirect
 * through (`serviceWorkerConfig.ts`). By the time this page renders, the app has
 * registered the current worker, which leaves `/oauth` to the server, so one
 * reload completes the request. A session flag keeps it to one automatic reload,
 * and the button is there if that still fails.
 */
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import Box from '@mui/joy/Box'
import Button from '@mui/joy/Button'
import Sheet from '@mui/joy/Sheet'
import Stack from '@mui/joy/Stack'
import Typography from '@mui/joy/Typography'
import { tr } from '../localization/i18n.js'

/** How long to wait for the updated service worker to take control. */
const WORKER_WAIT_MS = 4_000

/** Wait until a new service worker controls the page, or the timeout passes. */
function waitForWorker(): Promise<void> {
  return new Promise((resolve) => {
    if (!('serviceWorker' in navigator)) {
      resolve()
      return
    }
    const done = () => resolve()
    navigator.serviceWorker.addEventListener('controllerchange', done, {
      once: true,
    })
    void navigator.serviceWorker
      .getRegistration()
      .then((registration) => registration?.update())
      .catch(() => {})
    setTimeout(done, WORKER_WAIT_MS)
  })
}

export function OAuthRelayPage() {
  useTranslation()

  useEffect(() => {
    const key = `oauth-relay:${window.location.pathname}${window.location.search}`
    if (sessionStorage.getItem(key)) return
    sessionStorage.setItem(key, '1')
    void waitForWorker().then(() => window.location.reload())
  }, [])

  return (
    <Box
      sx={{
        minHeight: '100dvh',
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr)',
        placeItems: 'center',
        p: 2,
      }}
    >
      <Sheet
        variant="outlined"
        sx={{ p: 3, borderRadius: 'lg', width: '100%', maxWidth: 440 }}
      >
        <Stack spacing={2}>
          <Typography level="title-md">
            {tr('Connecting your assistant…')}
          </Typography>
          <Button onClick={() => window.location.reload()}>
            {tr('Continue')}
          </Button>
        </Stack>
      </Sheet>
    </Box>
  )
}
