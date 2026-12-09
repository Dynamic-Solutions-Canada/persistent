/**
 * In production the OAuth and MCP routes answer only on the canonical origin
 * (the first CLIENT_ORIGIN), compared with the Host header as nginx passes it.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Request } from 'express'

process.env.DATABASE_URL ??= 'postgresql://localhost:5432/test'
process.env.NODE_ENV = 'production'
process.env.CLIENT_ORIGIN =
  'https://persistent-reminders.app,https://persistent.dynamic-solutions.ca'
const { isCanonicalRequest, issuer, mcpResourceUrl } =
  await import('./config.js')

/** A request carrying only a Host header. */
function withHost(host: string | undefined): Request {
  return {
    get: (name: string) => (name.toLowerCase() === 'host' ? host : undefined),
  } as Request
}

test('the issuer and MCP URL come from the first origin', () => {
  assert.equal(issuer, 'https://persistent-reminders.app')
  assert.equal(mcpResourceUrl, 'https://persistent-reminders.app/mcp')
})

test('only the canonical host is accepted in production', () => {
  assert.equal(isCanonicalRequest(withHost('persistent-reminders.app')), true)
  assert.equal(isCanonicalRequest(withHost('PERSISTENT-REMINDERS.APP')), true)
  assert.equal(
    isCanonicalRequest(withHost('persistent.dynamic-solutions.ca')),
    false,
  )
  assert.equal(isCanonicalRequest(withHost(undefined)), false)
})
