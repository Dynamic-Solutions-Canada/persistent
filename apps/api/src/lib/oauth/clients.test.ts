/**
 * The authorize-request checks that decide whether a consent page may be shown
 * at all: only the built-in client, its exact redirect, PKCE S256 and its own
 * scope are accepted (docs/home-assistant-integration.md).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

// server.ts imports Prisma, whose env refuses to load without a database URL.
// Nothing here connects.
process.env.DATABASE_URL ??= 'postgresql://localhost:5432/test'
const { findOAuthClient, resolveScope } = await import('./clients.js')
const { OAuthError, s256Challenge, validateAuthorizeRequest } =
  await import('./server.js')

const valid = {
  clientId: 'home-assistant',
  redirectUri: 'https://my.home-assistant.io/redirect/oauth',
  codeChallengeMethod: 'S256',
}

test('the Home Assistant client is accepted with its fixed redirect', () => {
  assert.deepEqual(validateAuthorizeRequest(valid), {
    clientName: 'Home Assistant',
    scope: 'reminders',
  })
})

test('an unknown client, another redirect, plain PKCE or a foreign scope is refused', () => {
  const cases = [
    { ...valid, clientId: 'someone-else' },
    { ...valid, redirectUri: 'https://evil.example/redirect/oauth' },
    { ...valid, redirectUri: 'https://my.home-assistant.io/redirect/oauth/' },
    { ...valid, codeChallengeMethod: 'plain' },
    { ...valid, scope: 'reminders account' },
  ]
  for (const input of cases) {
    assert.throws(() => validateAuthorizeRequest(input), OAuthError)
  }
})

test('no requested scope means the client’s own scopes, and repeats collapse', () => {
  const client = findOAuthClient('home-assistant')
  assert.ok(client)
  assert.equal(resolveScope(client, undefined), 'reminders')
  assert.equal(resolveScope(client, 'reminders reminders'), 'reminders')
})

test('the S256 challenge is unpadded base64url of the SHA-256', () => {
  // Expected value from `openssl dgst -sha256 -binary | base64`, made URL-safe.
  assert.equal(
    s256Challenge('dBjftJeZ4CVP-mB92K9uhvlpxxqJWZMqDAjiQDS82Mg'),
    '0UYfn00pI147pvSVR5t3dr_-r8z04vhu3wkY6mpHTFo',
  )
})
