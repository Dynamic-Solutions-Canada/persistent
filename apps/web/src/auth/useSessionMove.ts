/**
 * Runs the move to the public address for this page (`sessionMove.ts`,
 * docs/auth-architecture.md): once the session is known, a browser tab is sent through the
 * server's handoff (or straight to the new address when signed out), a native host is asked to
 * move itself, and an installed web app is offered a notice instead.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { AuthConfig } from '@persistent/shared'
import { apiFetch } from '../lib/apiClient.js'
import { queryClient } from '../lib/queryClient.js'
import { AlarmPlugin, isNative } from '../native/alarmBridge.js'
import {
  isDesktopHost,
  requestHostOriginMove,
} from '../native/desktopBridge.js'
import {
  mirrorSyncConfig,
  setOriginMoveInProgress,
} from '../native/nativeSync.js'
import {
  buildCarry,
  claimMoveAttempt,
  handoffUrl,
  keepsPasskeysAfterMove,
  moveSurface,
  shouldMove,
} from './sessionMove.js'

/** True while an offline write is queued or in flight; moving would strand it. */
function hasPendingWrites(): boolean {
  return queryClient
    .getMutationCache()
    .getAll()
    .some(
      (mutation) =>
        mutation.state.isPaused || mutation.state.status === 'pending',
    )
}

/** Re-render when the connection comes and goes, so a page opened offline still moves later. */
function subscribeOnline(onChange: () => void): () => void {
  window.addEventListener('online', onChange)
  window.addEventListener('offline', onChange)
  return () => {
    window.removeEventListener('online', onChange)
    window.removeEventListener('offline', onChange)
  }
}

/** Whether this page runs as an installed web app rather than in a tab. */
function isStandalone(): boolean {
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  )
}

/**
 * Move this page when the server asks, at most once per page load.
 *
 * @param signedIn Whether a session is confirmed; null while it is still being checked.
 * @returns the target origin when an installed web app should show its notice, else null.
 */
export function useSessionMove(signedIn: boolean | null): string | null {
  const attempted = useRef(false)
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine)

  const { data: config } = useQuery({
    queryKey: ['auth-config'],
    queryFn: () => apiFetch<AuthConfig>('/api/auth/config'),
    networkMode: 'always',
    retry: false,
    staleTime: 5 * 60_000,
  })
  const moveTo = config?.moveTo ?? null

  // Decided on every render from current conditions; only the move itself is an effect.
  const eligible =
    signedIn !== null &&
    shouldMove({
      moveTo,
      origin: window.location.origin,
      online,
      pendingWrites: hasPendingWrites(),
    })
  const surface = eligible
    ? moveSurface({
        native: isNative(),
        desktop: isDesktopHost(),
        standalone: isStandalone(),
      })
    : null

  useEffect(() => {
    if (!eligible || !moveTo || attempted.current) return
    if (surface === 'installed' || surface === null) return
    attempted.current = true
    const carry = buildCarry(window.localStorage)

    /**
     * Count a native host's move, or stay when recent ones keep returning here
     * (claimMoveAttempt). A browser tab's handoff leaves this origin, so it is not counted.
     */
    const claim = () => claimMoveAttempt(window.localStorage, Date.now())

    // Each surface stays where it is on any failure; the next load tries again.
    if (surface === 'android') {
      if (signedIn && claim()) {
        // Hold the origin mirror until the host restarts on the new address.
        setOriginMoveInProgress(true)
        void AlarmPlugin.moveOrigin({ carry: carry ?? '' }).catch(() => {
          // Refused (or an older host): stay here, and mirror what the hold skipped.
          setOriginMoveInProgress(false)
          void mirrorSyncConfig()
        })
      }
      return
    }
    if (surface === 'desktop') {
      if (signedIn && claim()) requestHostOriginMove(carry ?? '')
      return
    }
    void (async () => {
      if (!(await keepsPasskeysAfterMove())) return
      const path = window.location.pathname + window.location.search
      window.location.replace(
        signedIn
          ? handoffUrl(moveTo, path, carry)
          : `${moveTo}${path}${carry ? `#${carry}` : ''}`,
      )
    })()
  }, [eligible, surface, signedIn, moveTo])

  return eligible && surface === 'installed' ? moveTo : null
}
