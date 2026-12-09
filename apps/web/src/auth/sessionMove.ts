/**
 * Moving pages from the original address to the public one without signing in again
 * (docs/auth-architecture.md, "Moving sessions to the public address").
 *
 * The server says where to move (`moveTo` in `/api/auth/config`, null while moving is off).
 * A browser tab moves through the server's one-time handoff, a native host is asked to move
 * itself (it copies its own session cookie), and an installed web app stays and is told about
 * the new address once, because browsers cannot migrate it across sites. Device preferences
 * travel in the URL fragment, which never reaches a server.
 *
 * Every step is best effort: when anything is missing or fails, the page simply stays where it
 * is, signed in, and tries again on its next load.
 */
import { DEVICE_STORAGE_KEYS, MOVE_ATTEMPTS_KEY } from '../lib/deviceStorage.js'

/** The fragment that carries device preferences to the new address. */
export const CARRY_PREFIX = 'persistent-move='
/** The longest carry fragment, matching what the native hosts accept. */
export const MAX_CARRY_LENGTH = 8192
/** The longest single preference value accepted from a carry. */
const MAX_VALUE_LENGTH = 6000

/** Keys a carry may hold: the registered device preferences, and nothing else. */
const PREFERENCE_KEYS: ReadonlySet<string> = new Set(
  DEVICE_STORAGE_KEYS.filter((entry) => entry.kind === 'preference').map(
    (entry) => entry.key,
  ),
)

/** Encode UTF-8 text as unpadded base64url. */
function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Decode unpadded base64url to UTF-8 text; throws on invalid input. */
function fromBase64Url(value: string): string {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) throw new Error('not base64url')
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4))
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
  return new TextDecoder().decode(bytes)
}

/**
 * The carry fragment (without `#`) for this origin's device preferences, or null when there
 * are none.
 *
 * Keys are added in registry order and one is skipped when it would push the fragment past
 * its limit, so an oversized list view never costs the theme and language.
 */
export function buildCarry(storage: Pick<Storage, 'getItem'>): string | null {
  const carried: Record<string, string> = {}
  let encoded: string | null = null

  for (const key of PREFERENCE_KEYS) {
    const value = storage.getItem(key)
    if (value === null || value.length > MAX_VALUE_LENGTH) continue

    const next = { ...carried, [key]: value }
    const candidate = CARRY_PREFIX + toBase64Url(JSON.stringify(next))
    if (candidate.length > MAX_CARRY_LENGTH) continue

    carried[key] = value
    encoded = candidate
  }

  return encoded
}

/**
 * The preferences in a location hash, or null when it is not a valid carry.
 *
 * The fragment is untrusted input: only registered preference keys with string values under
 * the size limit survive.
 */
export function parseCarry(hash: string): Record<string, string> | null {
  const fragment = hash.startsWith('#') ? hash.slice(1) : hash
  if (!fragment.startsWith(CARRY_PREFIX)) return null
  if (fragment.length > MAX_CARRY_LENGTH) return null

  let decoded: unknown
  try {
    decoded = JSON.parse(fromBase64Url(fragment.slice(CARRY_PREFIX.length)))
  } catch {
    return null
  }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
    return null
  }

  const accepted: Record<string, string> = {}
  for (const [key, value] of Object.entries(decoded)) {
    if (!PREFERENCE_KEYS.has(key)) continue
    if (typeof value !== 'string' || value.length > MAX_VALUE_LENGTH) continue
    accepted[key] = value
  }
  return accepted
}

/**
 * Apply preferences carried from the original address, before anything reads them.
 *
 * Runs once at startup, ahead of the settings provider and the first native sync, so the
 * moved page opens with the same theme, language and tones. A key this origin already has is
 * never overwritten. The fragment is removed either way.
 */
export function applyCarriedPreferences(
  win: Pick<Window, 'location' | 'history' | 'localStorage'> = window,
): void {
  const carried = parseCarry(win.location.hash)
  if (!win.location.hash.slice(1).startsWith(CARRY_PREFIX)) return

  try {
    if (carried) {
      for (const [key, value] of Object.entries(carried)) {
        if (win.localStorage.getItem(key) === null) {
          win.localStorage.setItem(key, value)
        }
      }
    }
  } catch {
    // Storage may be unavailable; the page still opens, with default preferences.
  }

  win.history.replaceState(
    win.history.state,
    '',
    win.location.pathname + win.location.search,
  )
}

/** Where this page runs, which decides how it moves. */
export type MoveSurface = 'android' | 'desktop' | 'installed' | 'browser'

/**
 * The surface for the move decision.
 *
 * Native hosts are checked first: an Android WebView or a desktop host may also report a
 * standalone display mode, and they move themselves.
 */
export function moveSurface(environment: {
  native: boolean
  desktop: boolean
  standalone: boolean
}): MoveSurface {
  if (environment.native) return 'android'
  if (environment.desktop) return 'desktop'
  if (environment.standalone) return 'installed'
  return 'browser'
}

/**
 * Whether this page should try to move now.
 *
 * Only when the server names a different origin, the page is served over https (never a
 * development address), it is online, and no offline write is waiting: a queued write belongs
 * to this origin's storage and would be stranded by the move.
 */
export function shouldMove(input: {
  moveTo: string | null | undefined
  origin: string
  online: boolean
  pendingWrites: boolean
}): boolean {
  if (!input.moveTo) return false
  if (!input.origin.startsWith('https://')) return false
  if (input.moveTo === input.origin) return false
  return input.online && !input.pendingWrites
}

/** The most moves one origin's pages may start within [MOVE_ATTEMPT_WINDOW_MS]. */
export const MOVE_ATTEMPT_LIMIT = 3
/** How long started moves count towards [MOVE_ATTEMPT_LIMIT]. */
export const MOVE_ATTEMPT_WINDOW_MS = 60 * 60_000

/**
 * Record a move this page is about to start, or refuse when too many already started.
 *
 * A move that reports success but leaves the page on the original address would otherwise
 * repeat on every load: an Android host restarts its screen after each move, so a page that
 * keeps coming back restarts it about once a second. The record lives in this origin's
 * `localStorage`, which survives those restarts (the hook's own once-per-load guard does not).
 * When storage cannot be read or written the move is refused, since nothing could stop a
 * loop; the page stays where it is, signed in.
 *
 * @param storage This origin's localStorage.
 * @param nowMs The current time, in epoch milliseconds.
 * @returns true when the move may start (and has been counted), false to stay.
 */
export function claimMoveAttempt(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  nowMs: number,
): boolean {
  try {
    const record = readMoveAttempts(storage.getItem(MOVE_ATTEMPTS_KEY))
    const windowOpen =
      record !== null &&
      nowMs >= record.firstAtMs &&
      nowMs - record.firstAtMs < MOVE_ATTEMPT_WINDOW_MS

    if (windowOpen && record.count >= MOVE_ATTEMPT_LIMIT) return false

    const next = windowOpen
      ? { firstAtMs: record.firstAtMs, count: record.count + 1 }
      : { firstAtMs: nowMs, count: 1 }
    storage.setItem(MOVE_ATTEMPTS_KEY, JSON.stringify(next))
    return true
  } catch {
    return false
  }
}

/** Parse a stored attempt record; anything malformed counts as none. */
function readMoveAttempts(
  raw: string | null,
): { firstAtMs: number; count: number } | null {
  if (raw === null) return null
  try {
    const parsed = JSON.parse(raw) as { firstAtMs?: unknown; count?: unknown }
    if (typeof parsed.firstAtMs !== 'number') return null
    if (typeof parsed.count !== 'number') return null
    return { firstAtMs: parsed.firstAtMs, count: parsed.count }
  } catch {
    return null
  }
}

/**
 * The browser's own handoff URL on the new address, with preferences in the fragment.
 *
 * @param moveTo The target origin from the server.
 * @param path The current path and query, which the server re-validates.
 * @param carry The carry fragment from `buildCarry`, or null.
 */
export function handoffUrl(
  moveTo: string,
  path: string,
  carry: string | null,
): string {
  const url = new URL('/api/auth/move/start', moveTo)
  url.searchParams.set('path', path)
  return url.toString() + (carry ? `#${carry}` : '')
}

/**
 * Whether the browser can still use existing passkeys on the new address.
 *
 * They stay tied to the original address and work on the new one only through Related Origin
 * Requests. A browser that reports it lacks them stays put, so its passkeys keep working; one
 * that cannot report capabilities at all is given the benefit of the doubt, since every browser
 * without the report predates passkeys in this app's support range or has them anyway.
 */
export async function keepsPasskeysAfterMove(): Promise<boolean> {
  const credential = (
    globalThis as {
      PublicKeyCredential?: {
        getClientCapabilities?: () => Promise<Record<string, boolean>>
      }
    }
  ).PublicKeyCredential
  if (typeof credential?.getClientCapabilities !== 'function') return true
  try {
    const capabilities = await credential.getClientCapabilities()
    return capabilities.relatedOrigins !== false
  } catch {
    return true
  }
}
