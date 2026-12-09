/**
 * Online launches use the current HTML; offline launches use the matching precache.
 * Default precache navigation would undo a build-check reload until the worker catches
 * up. No runtime HTML cache is kept, since it can outlive its content-hashed assets.
 *
 * Server-owned navigations are left to the browser: `/api`, `/ws`, and the AI
 * assistant paths `/mcp`, `/oauth` and `/.well-known`. `/oauth/authorize` answers
 * with a redirect (to the consent page, or back to the assistant), and a worker
 * that treated that as a failure served the app shell instead, which sent the user
 * home in the middle of connecting an assistant.
 */

/** Navigations the worker never handles, because the server answers them itself. */
export const SERVER_NAVIGATION_PATH =
  /^\/(?:api|ws|mcp|oauth|\.well-known)(?:\/|$)/i
import type { VitePWAOptions } from 'vite-plugin-pwa'

export const navigationCaching: NonNullable<
  NonNullable<VitePWAOptions['workbox']>['runtimeCaching']
>[number] = {
  urlPattern: ({ request, url }) =>
    request.mode === 'navigate' && !SERVER_NAVIGATION_PATH.test(url.pathname),
  handler: 'NetworkOnly',
  options: {
    precacheFallback: { fallbackURL: 'index.html' },
    plugins: [
      {
        fetchDidSucceed: async ({ response }: { response: Response }) => {
          // A redirect is a real answer, not a failure to fall back from.
          if (response.ok || response.type === 'opaqueredirect') return response
          throw new Error(`Navigation request failed with ${response.status}`)
        },
      },
    ],
  },
}
