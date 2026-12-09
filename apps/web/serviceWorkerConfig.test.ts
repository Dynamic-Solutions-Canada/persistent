/**
 * The service worker's navigation rule, tested the way the worker runs it: as
 * source text alone. That catches a rule that leans on anything outside itself,
 * which is missing in the generated `sw.js`, and checks that server-owned paths
 * (including the OAuth redirect that connects an AI assistant) stay with the server.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { navigationCaching } from './serviceWorkerConfig.ts'

type Matcher = (options: { request: { mode: string }; url: URL }) => boolean

/** Rebuild the rule from its source text, as the generated worker does. */
function isolatedMatcher(): Matcher {
  const source = String(navigationCaching.urlPattern)
  return new Function(`return (${source})`)() as Matcher
}

/** Whether the worker would handle a page navigation to this path. */
function handles(path: string): boolean {
  return isolatedMatcher()({
    request: { mode: 'navigate' },
    url: new URL(path, 'https://persistent-reminders.app'),
  })
}

test('the rule runs on its own, with nothing from this module', () => {
  assert.doesNotThrow(() => handles('/'))
})

test('server-owned paths are left to the server', () => {
  for (const path of [
    '/api/reminders',
    '/ws',
    '/mcp',
    '/oauth/authorize',
    '/.well-known/oauth-authorization-server',
  ]) {
    assert.equal(handles(path), false, path)
  }
})

test('app pages, including the consent page, stay with the worker', () => {
  for (const path of ['/', '/connect/abc', '/settings/account', '/oauthish']) {
    assert.equal(handles(path), true, path)
  }
})
