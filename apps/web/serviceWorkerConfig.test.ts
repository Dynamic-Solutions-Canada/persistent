/**
 * The service worker leaves server-owned navigations alone, so the OAuth redirect
 * that connects an AI assistant reaches the browser instead of the app shell.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SERVER_NAVIGATION_PATH } from './serviceWorkerConfig.ts'

test('server-owned paths are excluded from the navigation handler', () => {
  for (const path of [
    '/api/reminders',
    '/ws',
    '/mcp',
    '/oauth/authorize',
    '/.well-known/oauth-authorization-server',
  ]) {
    assert.equal(SERVER_NAVIGATION_PATH.test(path), true, path)
  }
})

test('app pages, including the consent page, stay with the worker', () => {
  for (const path of ['/', '/connect/abc', '/settings/account', '/oauthish']) {
    assert.equal(SERVER_NAVIGATION_PATH.test(path), false, path)
  }
})
