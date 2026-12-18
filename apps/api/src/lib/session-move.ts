/**
 * Moving a signed-in browser from the original address to the public one without signing in
 * again (docs/auth-architecture.md, "Moving sessions to the public address").
 *
 * A session cookie is host-only, so the server hands a fresh session over in three redirects:
 * `start` on the target sets a random state cookie, `issue` on the original host turns that
 * host's session into a single-use code bound to the state's hash, and `complete` on the target
 * starts a session only when the code is fresh and bound to this browser's state.
 *
 * This module owns the policy; `handoff-codes.ts` owns the codes and `routes/session-move.ts`
 * the HTTP. A restart between `issue` and `complete` costs that one move, which the page
 * retries on its next load.
 */
import { HandoffCodes } from './handoff-codes.js'

/** The two hosts of a move, both fixed by configuration. */
export interface SessionMoveConfig {
  /** The public origin sessions move to (MOVE_SESSIONS_TO). */
  target: string
  /** The original origin sessions move from: the one other https origin in CLIENT_ORIGIN. */
  source: string
}

/** How long a handoff code may wait between `issue` and `complete`. */
export const MOVE_CODE_TTL_MS = 60_000
/** How long the browser's state cookie lives, covering both redirects. */
export const MOVE_STATE_MAX_AGE_SECONDS = 120
/** The state cookie set by `start` and consumed by `complete`. */
export const MOVE_STATE_COOKIE = 'persistent_move'

/**
 * The move's hosts, or null when moving is off.
 *
 * Moving is on only when MOVE_SESSIONS_TO names one of the https origins in CLIENT_ORIGIN and
 * exactly one other https origin exists to move from. Anything else (unset, a typo, a
 * development checkout's several local origins) turns it off rather than guessing.
 *
 * @param moveTo MOVE_SESSIONS_TO as configured, possibly undefined.
 * @param webOrigins The CLIENT_ORIGIN entries.
 */
export function sessionMoveConfig(
  moveTo: string | undefined,
  webOrigins: string[],
): SessionMoveConfig | null {
  if (!moveTo) return null

  const target = originOf(moveTo)
  const https = webOrigins
    .map(originOf)
    .filter(
      (origin): origin is string => origin?.startsWith('https://') ?? false,
    )
  if (!target || !https.includes(target)) return null

  const sources = https.filter((origin) => origin !== target)
  if (sources.length !== 1) return null

  return { target, source: sources[0] as string }
}

/** The normalized origin of a URL, or null when it does not parse. */
function originOf(value: string): string | null {
  try {
    return new URL(value.trim()).origin
  } catch {
    return null
  }
}

/**
 * Whether a request reached the API under the given origin's host.
 *
 * @param hostHeader The request's Host header, as nginx passes it through.
 * @param origin The origin to compare with.
 */
export function isRequestFor(
  hostHeader: string | undefined,
  origin: string,
): boolean {
  if (!hostHeader) return false
  return hostHeader.toLowerCase() === new URL(origin).host.toLowerCase()
}

/**
 * The path to land on after a move, or `/` when the requested one is unsafe.
 *
 * Root-relative only (the host bridge's `navigate.path` rule): it must start with one `/`,
 * contain no backslash, control or space characters, and never point into the API.
 */
export function safeReturnPath(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) {
    return '/'
  }
  if (!value.startsWith('/') || value.startsWith('//')) return '/'
  if (hasUnsafeCharacter(value)) return '/'
  if (
    value === '/api' ||
    value.startsWith('/api/') ||
    value.startsWith('/api?')
  )
    return '/'
  return value
}

/** Whether a path holds a backslash, whitespace or a control character. */
function hasUnsafeCharacter(value: string): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0)
    if (char === '\\' || /\s/.test(char) || code < 0x20 || code === 0x7f) {
      return true
    }
  }
  return false
}

/** Handoff codes between `issue` and `complete`, bound to the browser's state. */
export const moveCodes = new HandoffCodes(MOVE_CODE_TTL_MS)
