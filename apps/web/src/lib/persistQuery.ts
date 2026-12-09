/**
 * Persist the TanStack Query cache to localStorage so owned reminders and
 * firings render offline (e.g. the Capacitor WebView with no network), and
 * queued mutations survive a reload, bound to the saved account profile. Auth,
 * share, assignment, and admin queries are excluded; occurrence feeds are saved with
 * recipient firings removed. Paused writes and rollback contexts are filtered
 * to owned targets on serialization and restoration.
 *
 * The cache holds DTOs shaped by the version that wrote them, so it is busted on
 * every app version: restoring rows from an older release into newer components
 * feeds them fields that release didn't have. `category` -> `type` did exactly
 * that — the restored reminders had no `type`, so the type-icon lookup returned
 * `undefined` and rendering it crashed the view. History was the lasting casualty,
 * because its query is only observed on that page: invalidation doesn't refetch a
 * query nobody is watching, so the bad rows were re-rendered (and re-crashed) on
 * every visit instead of being replaced. One refetch after an update is a cheap
 * price for never shipping an old cache into new code.
 */
import { createSyncStoragePersister } from '@tanstack/query-sync-storage-persister'
import type { PersistQueryClientOptions } from '@tanstack/react-query-persist-client'
import { serializeOwnedCache } from './serializeOwnedCache.js'
import {
  readOfflineUser,
  QUERY_CACHE_KEY,
  OFFLINE_MAX_AGE,
} from '../auth/offlineSession.js'
import {
  deserializeAccountCache,
  serializeAccountCache,
} from './accountCache.js'

const persister = createSyncStoragePersister({
  storage: window.localStorage,
  key: QUERY_CACHE_KEY,
  serialize: (client) =>
    serializeAccountCache(
      serializeOwnedCache(client),
      readOfflineUser(window.localStorage)?.id ?? null,
    ),
  deserialize: (raw) =>
    deserializeAccountCache(
      raw,
      readOfflineUser(window.localStorage)?.id ?? null,
    ),
})

// Revocable cross-user access and credentials must not survive in an offline cache.
// The public app catalog has its own account-independent last-good cache.
const EXCLUDED_PREFIXES = [
  'auth',
  'shares',
  // Another person's name and reminder title, which a withdrawn request must
  // not leave behind on this device.
  'requests',
  'assignments',
  'admin',
  'announcements',
  'promoted-apps',
  // A pending AI assistant connection is one-off, and the connected assistants
  // are revocable access; neither should be restored from an offline cache.
  'oauth-request',
  'connected-apps',
]

export const persistOptions: Omit<PersistQueryClientOptions, 'queryClient'> = {
  persister,
  // Any cache written by a different build is discarded rather than restored.
  buster: __APP_VERSION__,
  // Keep cached data usable across long offline stretches; must be <= the
  // query gcTime so entries aren't garbage-collected before this expires.
  maxAge: OFFLINE_MAX_AGE,
  dehydrateOptions: {
    shouldDehydrateQuery: (query) =>
      query.state.status === 'success' &&
      !EXCLUDED_PREFIXES.includes(String(query.queryKey[0])) &&
      // Search results carry the search term; past searches must not stay
      // readable on the device.
      !query.queryKey.includes('search'),
  },
}
