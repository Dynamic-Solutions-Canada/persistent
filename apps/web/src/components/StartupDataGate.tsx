/**
 * Hide stale pages during first load and foreground refresh without discarding open
 * dialogs or drafts.
 *
 * A return after a short break (under [SHORT_BREAK_MS]) refreshes behind the page
 * instead: the page was live until it was hidden, the WebSocket kept it current, and
 * a spinner on every reopen made the app feel slow (GitHub issue #38). The session
 * is still re-confirmed, queued writes still wait for it, and an account change or a
 * failed refresh still covers the page.
 */
import { useTranslation } from 'react-i18next'
import { flushSync } from 'react-dom'
import { tr } from '../localization/i18n.js'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { App as CapacitorApp } from '@capacitor/app'
import type { PluginListenerHandle } from '@capacitor/core'
import { isCancelledError, useQueryClient } from '@tanstack/react-query'
import { Alert, Button, Stack, Typography } from '@mui/joy'
import { useAuth } from '../auth/useAuth.js'
import { isNative } from '../native/alarmBridge.js'
import { onHostMessage } from '../native/desktopBridge.js'
import { useResetOnChange } from '@dynamic-solutions-canada/web-app-kit'
import { AppLoading } from './AppLoading.js'
import { StartupDataContext } from './startupDataContext.js'

/** How long the app may be away and still come back without the covering spinner. */
const SHORT_BREAK_MS = 5 * 60_000

export function StartupDataGate({ children }: { children: ReactNode }) {
  useTranslation()
  const queryClient = useQueryClient()
  const { offline, refreshSession } = useAuth()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const generation = useRef(0)
  // When the page last showed confirmed data: a refresh that settled, or the moment
  // it was hidden while showing one. 0 until the first refresh settles.
  const freshAt = useRef(0)
  const showingFresh = useRef(false)

  /**
   * Join active page requests, including cache hits, after restoring and confirming
   * the account. `cover` hides the page behind the spinner while this runs; a quiet
   * refresh leaves it showing and only covers it if the refresh fails.
   */
  const refresh = useCallback(
    async (checkSession: boolean, cover = true) => {
      const current = ++generation.current
      if (cover) setLoading(true)
      setError(false)
      try {
        const sessionOffline = checkSession
          ? (await refreshSession()).offline
          : offline
        if (!sessionOffline) {
          await queryClient.resumePausedMutations()
          // Product news refreshes on foreground too, but cannot block reminders.
          void queryClient.refetchQueries({
            type: 'active',
            predicate: (query) => query.meta?.startupOptional === true,
          })
          // Reconnect resets queries to recheck sharing grants. A cancelled
          // request is superseded, not failed: join its replacement before opening
          // the page. Account changes and backgrounding invalidate this generation.
          while (current === generation.current) {
            try {
              await queryClient.refetchQueries(
                {
                  type: 'active',
                  predicate: (query) =>
                    query.queryKey[0] !== 'auth' &&
                    query.meta?.startupOptional !== true,
                },
                { cancelRefetch: false, throwOnError: true },
              )
              break
            } catch (failure) {
              if (!isCancelledError(failure)) throw failure
            }
          }
        }
        if (current === generation.current) {
          freshAt.current = Date.now()
          showingFresh.current = true
        }
      } catch {
        // QueryCache reports the underlying failure. Keep stale content hidden
        // and give the user a visible retry instead of treating an HTTP error as offline.
        if (current === generation.current) {
          showingFresh.current = false
          setError(true)
        }
      } finally {
        if (current === generation.current) setLoading(false)
      }
    },
    [queryClient, offline, refreshSession],
  )

  // Connection changes must cover cached content before the next paint, so the
  // reset happens during render. Query refresh itself waits for child observers to
  // mount in the passive effect below.
  useResetOnChange([refresh], () => {
    showingFresh.current = false
    setLoading(true)
  })

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- starts the startup data fetch, a network sync; its loading and error flags are its own
    void refresh(false)
    const requests = generation
    return () => {
      requests.current++
    }
  }, [refresh])

  useEffect(() => {
    let disposed = false
    let nativeListener: PluginListenerHandle | undefined
    // A short break refreshes quietly; a longer one covers the page first, before
    // the next paint, so data that may be stale is not on screen while it loads.
    const resume = () => {
      const away = Date.now() - freshAt.current
      if (showingFresh.current && away < SHORT_BREAK_MS) {
        void refresh(true, false)
        return
      }
      showingFresh.current = false
      flushSync(() => setLoading(true))
      void refresh(true)
    }
    const visible = () => {
      if (document.visibilityState === 'visible') {
        resume()
        return
      }
      // A page showing confirmed data was live until now, so the break is measured
      // from here. A refresh still running is abandoned; one that was covering left
      // the page marked not fresh, so the return covers again.
      generation.current++
      if (showingFresh.current) freshAt.current = Date.now()
    }
    document.addEventListener('visibilitychange', visible)
    const removeHostListener = onHostMessage((message) => {
      if (message.type === 'checkForUpdate') resume()
    })
    if (isNative()) {
      void CapacitorApp.addListener('resume', resume).then((listener) => {
        if (disposed) void listener.remove()
        else nativeListener = listener
      })
    }
    return () => {
      disposed = true
      document.removeEventListener('visibilitychange', visible)
      removeHostListener()
      void nativeListener?.remove()
    }
  }, [refresh])

  return (
    <StartupDataContext.Provider value={!loading && !error}>
      {loading && <AppLoading />}
      {error && (
        <Stack spacing={2} sx={{ p: 3 }}>
          <Typography>{tr('Could not refresh your reminders.')}</Typography>
          <Button
            variant="soft"
            onClick={() => {
              void refresh(true)
            }}
          >
            {tr('Retry')}
          </Button>
        </Stack>
      )}
      {/* Pages must mount to register their queries. Hidden keeps their cached
          content out of both the screen and accessibility tree until refresh settles. */}
      <div hidden={loading || error}>
        {offline && (
          <Alert color="warning" variant="soft" sx={{ m: 2 }}>
            {tr(
              'Offline. Showing saved reminders. Changes will sync when you reconnect.',
            )}
            <Button
              variant="plain"
              size="sm"
              color="neutral"
              onClick={() => {
                void refresh(true)
              }}
            >
              {tr('Reconnect')}
            </Button>
          </Alert>
        )}
        {children}
      </div>
    </StartupDataContext.Provider>
  )
}
