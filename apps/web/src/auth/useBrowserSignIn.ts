/**
 * Signing a desktop app in through the system browser, from the app's own page
 * (docs/auth-architecture.md, "Desktop apps: signing in through the browser").
 *
 * The host opens the browser and waits; this hook offers it when the host can, tracks the
 * attempt, and redeems the result. An older host never reports the capability, so its page
 * keeps every in-app method.
 */
import { useEffect, useEffectEvent, useState } from 'react'
import type { BrowserSignInComplete } from '@persistent/shared'
import { useAuth } from './useAuth.js'
import { tr } from '../localization/i18n.js'
import { extractErrorMessage } from '../localization/errorMessage.js'
import {
  isDesktopHost,
  onHostMessage,
  startBrowserSignIn,
} from '../native/desktopBridge.js'
import { useHostSettings } from '../native/useHostSettings.js'

/** How long to wait for the host's capabilities before showing the in-app methods. */
const HOST_REPLY_MS = 1000

export interface BrowserSignIn {
  /**
   * `unknown` briefly, until the host says what it can do; then whether the browser is this
   * app's way to sign in. Always `unavailable` outside a desktop host.
   */
  support: 'unknown' | 'available' | 'unavailable'
  /** `waiting` while the user is in the browser, `completing` while the result is redeemed. */
  status: 'idle' | 'waiting' | 'completing'
  /** Open the browser, or open it again. */
  start: () => void
}

/** @param onError Shows a failure, or clears the last one when null. */
export function useBrowserSignIn(
  onError: (message: string | null) => void,
): BrowserSignIn {
  const { completeBrowserSignIn } = useAuth()
  const { settings } = useHostSettings()
  const [status, setStatus] = useState<BrowserSignIn['status']>('idle')
  const [gaveUp, setGaveUp] = useState(false)

  const failed = useEffectEvent((error?: unknown) => {
    setStatus('idle')
    onError(extractErrorMessage(error, tr('sign-in.browser-failed')))
  })
  const complete = useEffectEvent((handoff: BrowserSignInComplete) => {
    setStatus('completing')
    // On success the auth query changes and App swaps to the shell.
    return completeBrowserSignIn(handoff)
  })

  useEffect(() => {
    if (!isDesktopHost()) return
    const timer = setTimeout(() => setGaveUp(true), HOST_REPLY_MS)
    return () => clearTimeout(timer)
  }, [])

  useEffect(
    () =>
      onHostMessage((message) => {
        if (message.type === 'browserSignInFailed') failed()
        if (message.type === 'browserSignIn') {
          const { code, verifier } = message
          complete({ code, verifier }).catch((error: unknown) => failed(error))
        }
      }),
    [],
  )

  function start() {
    onError(null)
    setStatus('waiting')
    startBrowserSignIn()
  }

  const support = settings
    ? settings.browserSignIn === true
      ? 'available'
      : 'unavailable'
    : isDesktopHost() && !gaveUp
      ? 'unknown'
      : 'unavailable'

  return { support, status, start }
}
