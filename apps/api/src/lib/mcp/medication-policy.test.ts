import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  allowsMedicationReminders,
  assertVisibleTo,
  hiddenNotice,
  isHiddenFrom,
} from './medication-policy.js'

test('ChatGPT is recognised by its metadata address or its redirect address', () => {
  for (const client of [
    {
      id: 'https://chatgpt.com/oauth/client.json',
      redirectUris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
    },
    { id: 'registered', redirectUris: ['https://chatgpt.com/connector/abc'] },
    { id: 'registered', redirectUris: ['https://platform.openai.com/cb'] },
    {
      id: 'registered',
      redirectUris: ['http://localhost/cb', 'https://chat.openai.com/cb'],
    },
  ]) {
    assert.equal(allowsMedicationReminders(client), false)
  }
})

test('other assistants, and lookalike domains, keep medication reminders', () => {
  for (const client of [
    {
      id: 'https://claude.ai/oauth/claude-code-client-metadata',
      redirectUris: ['http://localhost/callback'],
    },
    {
      id: 'registered',
      redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
    },
    { id: 'registered', redirectUris: ['https://notchatgpt.com/cb'] },
    { id: 'registered', redirectUris: ['https://chatgpt.com.example/cb'] },
  ]) {
    assert.equal(allowsMedicationReminders(client), true)
  }
})

test('only medication reminders are hidden, and only where not allowed', () => {
  const restricted = { medicationReminders: false }
  assert.equal(isHiddenFrom(restricted, 'MEDICATION'), true)
  assert.equal(isHiddenFrom(restricted, 'TODO'), false)
  assert.equal(isHiddenFrom({ medicationReminders: true }, 'MEDICATION'), false)
  assert.throws(() => assertVisibleTo(restricted, 'MEDICATION'), /Persistent/)
})

test('the notice appears only when needed and never names the kind', () => {
  assert.deepEqual(hiddenNotice(false), {})
  assert.doesNotMatch(hiddenNotice(true).notice ?? '', /medic/i)
})
