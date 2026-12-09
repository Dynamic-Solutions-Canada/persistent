/** Scope parsing for agent tokens: known scopes only, de-duplicated. */
import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.DATABASE_URL ??= 'postgresql://localhost:5432/test'
const { parseScopes } = await import('./config.js')

test('known scopes pass, de-duplicated; any unknown scope fails the whole list', () => {
  assert.deepEqual(parseScopes(['reminders:read', 'reminders:read', '']), [
    'reminders:read',
  ])
  assert.deepEqual(parseScopes(['reminders:write', 'reminders:read']), [
    'reminders:write',
    'reminders:read',
  ])
  assert.equal(parseScopes(['reminders:read', 'admin']), null)
  assert.deepEqual(parseScopes([]), [])
})
