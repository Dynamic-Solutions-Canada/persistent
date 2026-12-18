/**
 * Thin fetch wrapper for JSON endpoints (`apiFetch`) and file attachments
 * (`apiDownload`). Sends cookies by default, throws a typed ApiError on non-2xx,
 * and parses the JSON body. Use this instead of bare fetch.
 * Public external requests must explicitly set credentials to 'omit'.
 */
import { LOCALE_HEADER } from '@persistent/shared'
import { extractErrorMessage } from '../localization/errorMessage.js'
import { tr } from '../localization/i18n.js'
import { getLocale } from '../localization/localeState.js'

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const response = await send(path, options)
  const text = await response.text()
  return (text ? safeParse(text) : null) as T
}

/**
 * Fetch a same-origin file attachment, such as the account export, with the same
 * cookies, locale header and typed errors as `apiFetch`.
 *
 * @returns the body and the file name from `Content-Disposition`, or null when the
 *   server named none.
 */
export async function apiDownload(
  path: string,
  options: RequestInit = {},
): Promise<{ blob: Blob; fileName: string | null }> {
  const response = await send(path, options)
  const disposition = response.headers.get('content-disposition') ?? ''
  const fileName = /filename="([^"]+)"/.exec(disposition)?.[1] ?? null
  return { blob: await response.blob(), fileName }
}

/**
 * Send one request with the shared headers.
 *
 * @throws ApiError on a non-2xx status, or a TypeError with a readable message when our
 *   server cannot be reached at all (see `connectionError`).
 */
async function send(path: string, options: RequestInit): Promise<Response> {
  // Public promo requests can be cross-origin and must carry no device metadata.
  const headers = new Headers(options.headers)
  if (options.body && !headers.has('content-type'))
    headers.set('content-type', 'application/json')
  const sameOrigin = isSameOriginRequest(path)
  if (sameOrigin && options.credentials !== 'omit')
    headers.set(LOCALE_HEADER, getLocale())
  else headers.delete(LOCALE_HEADER)
  const response = await fetch(path, {
    credentials: 'include',
    ...options,
    headers,
  }).catch((error: unknown) => {
    throw sameOrigin ? connectionError(error) : error
  })
  if (response.ok) return response

  const text = await response.text()
  const body = text ? safeParse(text) : null
  // Our API always answers with a JSON object. A 5xx without one is the proxy or Cloudflare
  // reporting that the API is down, and its HTML page is not a message for a person.
  if (sameOrigin && response.status >= 500 && !isJsonObject(body))
    throw new ApiError(response.status, unreachableMessage())
  throw new ApiError(
    response.status,
    extractErrorMessage(
      localizedErrorBody(body),
      `Request failed (${response.status}).`,
    ),
  )
}

/**
 * Replace the browser's untranslated network failure ("Failed to fetch", worded differently
 * by each engine) with a message a person can act on. This happens whenever the server does
 * not answer, including while `navigator.onLine` is still true.
 *
 * It stays a TypeError because that is how `loadSession` recognises a connection failure and
 * allows offline access. Anything else, such as a cancelled or timed-out request, passes
 * through unchanged.
 */
function connectionError(error: unknown): unknown {
  if (!(error instanceof TypeError)) return error
  return new TypeError(unreachableMessage(), { cause: error })
}

/** What a person sees when our server does not answer, in their language. */
function unreachableMessage(): string {
  return tr('connection.server-unreachable')
}

function isJsonObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/** Prefer the additive localized message, retaining compatibility with English-only servers. */
function localizedErrorBody(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value
  const body = value as { message?: unknown; code?: unknown }
  return typeof body.code === 'string' && typeof body.message === 'string'
    ? body.message
    : value
}

/** Canonical URL parsing also rejects slash/backslash URLs that browsers interpret as another origin. */
export function isSameOriginRequest(path: string): boolean {
  if (typeof window === 'undefined')
    return (
      path.startsWith('/') && !path.startsWith('//') && !path.includes('\\')
    )
  try {
    return new URL(path, window.location.href).origin === window.location.origin
  } catch {
    return false
  }
}
