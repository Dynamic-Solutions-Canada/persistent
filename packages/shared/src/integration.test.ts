/**
 * The Home Assistant integration's contract fixture parses with the shared event
 * schema, so a server-side shape change fails here before it reaches installed
 * integrations (TEST-4; integrations/home-assistant/AGENTS.md).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  integrationEventSchema,
  integrationFiringEventTypes,
} from './integration.js'

const fixture = fileURLToPath(
  new URL(
    '../../../integrations/home-assistant/tests/fixtures/stream-events.json',
    import.meta.url,
  ),
)

test('every event in the integration fixture matches the stream schema', () => {
  const events = JSON.parse(readFileSync(fixture, 'utf8')) as unknown[]
  assert.ok(events.length > 0)
  for (const event of events) {
    const parsed = integrationEventSchema.safeParse(event)
    assert.ok(parsed.success, JSON.stringify(parsed.error?.issues))
  }
})

test('the integration knows every firing event the server can send', () => {
  const constants = readFileSync(
    fileURLToPath(
      new URL(
        '../../../integrations/home-assistant/custom_components/persistent/const.py',
        import.meta.url,
      ),
    ),
    'utf8',
  )
  for (const type of integrationFiringEventTypes) {
    assert.ok(constants.includes(`"${type}"`), `const.py lacks ${type}`)
  }
})
