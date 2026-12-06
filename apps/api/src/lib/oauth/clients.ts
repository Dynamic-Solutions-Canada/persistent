/**
 * The OAuth clients Persistent accepts. Built in rather than registered: each is
 * a public client (no secret), so what protects a user is that its redirect URIs
 * are fixed here and PKCE is required. See docs/home-assistant-integration.md.
 */
import { INTEGRATION_SCOPE } from '@persistent/shared'

export interface OAuthClient {
  id: string
  /** Shown on the consent page and in Settings > Connected apps. Product names are not translated. */
  name: string
  /** Exact-match redirect URIs. */
  redirectUris: readonly string[]
  /** Scopes this client may be granted. */
  scopes: readonly string[]
}

const clients: readonly OAuthClient[] = [
  {
    id: 'home-assistant',
    name: 'Home Assistant',
    // Home Assistant's fixed cloud OAuth redirect; My Home Assistant forwards the
    // browser to the user's own instance, so no per-instance URL is ever trusted.
    redirectUris: ['https://my.home-assistant.io/redirect/oauth'],
    scopes: [INTEGRATION_SCOPE],
  },
]

/** The built-in client with this id, or null. */
export function findOAuthClient(clientId: string): OAuthClient | null {
  return clients.find((client) => client.id === clientId) ?? null
}

/**
 * The scope to grant for a request: the client's scopes when none was asked
 * for, or null when the request names a scope the client may not have.
 */
export function resolveScope(
  client: OAuthClient,
  requested: string | undefined,
): string | null {
  const asked = (requested ?? '').split(' ').filter(Boolean)
  if (asked.length === 0) return client.scopes.join(' ')
  if (!asked.every((scope) => client.scopes.includes(scope))) return null
  return [...new Set(asked)].join(' ')
}
