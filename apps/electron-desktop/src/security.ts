/** URL policy used by hosted windows and every privileged bridge call. */
export function serverOrigin(value: string): string {
  const url = new URL(value)
  const loopback =
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.hostname.endsWith('.localhost')
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
    throw new Error('Use HTTPS, or HTTP on localhost for development')
  if (
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new Error(
      'Enter only the server origin, without a path or credentials',
    )
  return url.origin
}

export function isAppUrl(value: string, origin: string): boolean {
  try {
    const url = new URL(value)
    return url.origin === origin && !url.username && !url.password
  } catch {
    return false
  }
}

/** Only HTTPS browser links can leave the host. No arbitrary OS protocol execution. */
export function isExternalUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password
  } catch {
    return false
  }
}

export function isGoogleSignIn(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      url.origin === 'https://accounts.google.com' &&
      !url.username &&
      !url.password
    )
  } catch {
    return false
  }
}

/** Sign in with Apple's popup, which posts its result back to the page that opened it. */
export function isAppleSignIn(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      url.origin === 'https://appleid.apple.com' &&
      !url.username &&
      !url.password
    )
  } catch {
    return false
  }
}

/** A sign-in provider's own pages, which stay in the managed sign-in views. */
export function isProviderSignIn(value: string): boolean {
  return isGoogleSignIn(value) || isAppleSignIn(value)
}

/**
 * The one page of the app's own origin that a trusted click may open in the system browser:
 * Settings at the "Download my data" section, because only a browser can save the export (A2).
 * Compared as a parsed URL (origin, path, query and fragment), never by text.
 */
export function isExportPage(value: string, server: string): boolean {
  try {
    const url = new URL(value)
    return (
      isExternalUrl(value) &&
      url.origin === server &&
      url.pathname === '/settings' &&
      url.search === '' &&
      url.hash === '#export'
    )
  } catch {
    return false
  }
}

/** Keep app and sign-in provider navigation in the managed views. */
export function externalLinkIntent(
  trusted: boolean,
  href: string,
  server: string,
): string | null {
  if (!trusted || !isExternalUrl(href)) return null
  if (isExportPage(href, server)) return href
  const origin = new URL(href).origin
  if (origin === server || isProviderSignIn(href)) return null
  return href
}
