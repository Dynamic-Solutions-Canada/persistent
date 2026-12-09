/**
 * Moving this install from the original address to the public one (`moveOrigin`,
 * docs/host-bridge-contract.md; docs/auth-architecture.md "Moving sessions to the public
 * address").
 *
 * The page asks; the host decides. Both addresses are fixed here and the page never names a
 * target, so a page can only ask an install on exactly the original address to move to exactly
 * the public one, and a custom self-hosted server is left alone. The session itself moves by
 * copying the profile's HttpOnly `persistent_auth` cookie to the public host, which the server
 * accepts there because it checks the secret, not the host. Nothing changes unless the copy reads
 * back.
 */
import type { Session } from 'electron'

/** The address installs used before the move. */
export const LEGACY_SERVER = 'https://persistent.dynamic-solutions.ca'
/** The public address every moved install uses. */
export const PUBLIC_SERVER = 'https://persistent-reminders.app'
/** The session cookie the server reads on either host. */
export const SESSION_COOKIE = 'persistent_auth'

/** Longest carried-preferences fragment accepted from the page. */
const MAX_CARRY_LENGTH = 8192
/** The fragment's fixed prefix, followed by base64url-encoded JSON. */
const CARRY_PATTERN = /^persistent-move=[A-Za-z0-9_-]*$/
/** Expiry for a copied cookie whose source reports none: the server's sliding window. */
const DEFAULT_COOKIE_SECONDS = 7 * 24 * 60 * 60

/**
 * The address to move to, or null when this install must stay.
 *
 * @param server The configured server origin.
 * @returns The public address only when the install is on exactly the original one.
 */
export function moveTarget(server: string): string | null {
  return server === LEGACY_SERVER ? PUBLIC_SERVER : null
}

/**
 * The page's carried-preferences fragment, or null when it is absent or malformed.
 *
 * @param value The `carry` field of the page's message, untrusted.
 */
export function validCarry(value: unknown): string | null {
  if (typeof value !== 'string') return null
  if (value.length > MAX_CARRY_LENGTH) return null
  return CARRY_PATTERN.test(value) ? value : null
}

/** The first URL the moved install loads, with the carried preferences in the fragment. */
export function moveUrl(carry: string | null): string {
  return carry ? `${PUBLIC_SERVER}/#${carry}` : `${PUBLIC_SERVER}/`
}

/**
 * The server an install starts with when its settings file names none.
 *
 * Installs that saved settings keep their address. One that never saved a server was on the
 * original address (the default before the move), so when its profile still holds a session
 * there it stays on that address instead of opening the new one signed out; the page then
 * moves it with its session.
 *
 * @param savedServer Whether the settings file named a server.
 * @param current The server the settings resolved to.
 * @param legacySession Whether the profile holds a session cookie for the original address.
 */
export function startupServer(
  savedServer: boolean,
  current: string,
  legacySession: boolean,
): string {
  if (savedServer) return current
  return legacySession ? LEGACY_SERVER : current
}

/** The subset of Electron's cookie store this module uses, so tests can pass a fake. */
export type CookieStore = Pick<Session['cookies'], 'get' | 'set'>

/**
 * Whether the profile holds an unexpired session cookie for an address.
 *
 * @param cookies The hosted profile's cookie store.
 * @param origin The address to look up.
 * @param nowSeconds The current time in seconds, for tests.
 */
export async function hasSession(
  cookies: CookieStore,
  origin: string,
  nowSeconds = Date.now() / 1000,
): Promise<boolean> {
  return (await sessionCookie(cookies, origin, nowSeconds)) !== null
}

/**
 * Copy the session cookie from the original address to the public one and read it back.
 *
 * @param cookies The hosted profile's cookie store.
 * @param nowSeconds The current time in seconds, for tests.
 * @returns true only when the public host now holds the same session; on false nothing the
 *   caller relies on has changed (a failed write leaves at most an unused cookie behind).
 */
export async function copySessionCookie(
  cookies: CookieStore,
  nowSeconds = Date.now() / 1000,
): Promise<boolean> {
  const source = await sessionCookie(cookies, LEGACY_SERVER, nowSeconds)
  if (!source) return false

  await cookies.set({
    url: PUBLIC_SERVER,
    name: SESSION_COOKIE,
    value: source.value,
    path: '/',
    secure: true,
    httpOnly: true,
    sameSite: 'lax',
    expirationDate:
      source.expirationDate ?? nowSeconds + DEFAULT_COOKIE_SECONDS,
  })

  // Confirm before anything switches: a profile that refused the write keeps the original.
  const copied = await sessionCookie(cookies, PUBLIC_SERVER, nowSeconds)
  return copied?.value === source.value
}

/** The unexpired HttpOnly session cookie for an address, or null. */
async function sessionCookie(
  cookies: CookieStore,
  origin: string,
  nowSeconds: number,
): Promise<{ value: string; expirationDate?: number } | null> {
  const found = await cookies.get({ url: origin, name: SESSION_COOKIE })
  const cookie = found.find(
    (candidate) =>
      candidate.httpOnly &&
      Boolean(candidate.value) &&
      (!candidate.expirationDate || candidate.expirationDate > nowSeconds),
  )
  return cookie
    ? { value: cookie.value, expirationDate: cookie.expirationDate }
    : null
}
