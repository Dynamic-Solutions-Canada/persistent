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
 *
 * The functions below are copied into the generated service worker as source
 * text, without anything they refer to, so they must be self-contained: no
 * imports or module-level constants inside them (v0.39.2 shipped a pattern
 * constant that did not exist in `sw.js`, which broke the offline fallback).
 */
import type { VitePWAOptions } from 'vite-plugin-pwa'

export const navigationCaching: NonNullable<
  NonNullable<VitePWAOptions['workbox']>['runtimeCaching']
>[number] = {
  urlPattern: ({ request, url }) =>
    request.mode === 'navigate' &&
    !/^\/(?:api|ws|mcp|oauth|\.well-known)(?:\/|$)/i.test(url.pathname),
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
