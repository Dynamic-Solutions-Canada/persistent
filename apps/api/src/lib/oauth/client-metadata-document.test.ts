/**
 * The checks that fence Client ID Metadata Document fetches: which client ids
 * are document URLs, which addresses a fetch may connect to, which redirect URIs
 * an assistant may register, how long a document is cached, and how long a fetch
 * may take.
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import http from 'node:http'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import {
  cacheLifetimeMs,
  canAuthenticateAsPublicClient,
  ClientMetadataError,
  fetchClientMetadataDocument,
  isAcceptableRedirectUri,
  isClientMetadataUrl,
  isPublicAddress,
} from './client-metadata-document.js'

test('only https URLs with a path, default port and no extras are metadata documents', () => {
  assert.equal(
    isClientMetadataUrl('https://claude.ai/oauth/claude-code-client-metadata'),
    true,
  )
  assert.equal(isClientMetadataUrl('https://example.com/'), false)
  assert.equal(isClientMetadataUrl('http://example.com/client.json'), false)
  assert.equal(
    isClientMetadataUrl('https://example.com:8443/client.json'),
    false,
  )
  assert.equal(
    isClientMetadataUrl('https://user@example.com/client.json'),
    false,
  )
  assert.equal(
    isClientMetadataUrl('https://example.com/client.json?a=1'),
    false,
  )
  assert.equal(isClientMetadataUrl('https://127.0.0.1/client.json'), false)
  assert.equal(isClientMetadataUrl('https://[::1]/client.json'), false)
  assert.equal(
    isClientMetadataUrl('3f1c2b9e-1111-4222-8333-944455556666'),
    false,
  )
})

test('a metadata fetch may never reach private, loopback or link-local addresses', () => {
  for (const address of [
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '192.168.1.10',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    'fd00::1',
    'fe80::1',
    '::ffff:127.0.0.1',
  ]) {
    assert.equal(isPublicAddress(address), false, address)
  }
  assert.equal(isPublicAddress('8.8.8.8'), true)
  assert.equal(isPublicAddress('2606:4700:4700::1111'), true)
  assert.equal(isPublicAddress('not-an-ip'), false)
})

test('assistants may register https redirects and loopback http, nothing else', () => {
  assert.equal(
    isAcceptableRedirectUri('https://claude.ai/api/mcp/auth_callback'),
    true,
  )
  assert.equal(isAcceptableRedirectUri('http://localhost/callback'), true)
  assert.equal(isAcceptableRedirectUri('http://127.0.0.1:3118/callback'), true)
  assert.equal(isAcceptableRedirectUri('http://example.com/callback'), false)
  assert.equal(
    isAcceptableRedirectUri('https://example.com/cb#fragment'),
    false,
  )
  assert.equal(isAcceptableRedirectUri('javascript:alert(1)'), false)
  assert.equal(isAcceptableRedirectUri('not a url'), false)
})

test('documents are cached by max-age, within a day, and not at all when uncacheable', () => {
  assert.equal(cacheLifetimeMs('max-age=600'), 600_000)
  assert.equal(cacheLifetimeMs('public, max-age=999999'), 24 * 60 * 60 * 1000)
  assert.equal(cacheLifetimeMs('no-store'), 0)
  assert.equal(cacheLifetimeMs(undefined), 60 * 60 * 1000)
})

test('a client that prefers another token method but supports none is accepted as public', () => {
  assert.equal(canAuthenticateAsPublicClient({}), true)
  assert.equal(
    canAuthenticateAsPublicClient({ token_endpoint_auth_method: 'none' }),
    true,
  )
  // ChatGPT's published client document (2026-12-09).
  assert.equal(
    canAuthenticateAsPublicClient({
      token_endpoint_auth_method: 'private_key_jwt',
      token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
    }),
    true,
  )
  assert.equal(
    canAuthenticateAsPublicClient({
      token_endpoint_auth_method: 'private_key_jwt',
    }),
    false,
  )
  assert.equal(
    canAuthenticateAsPublicClient({
      token_endpoint_auth_method: 'client_secret_basic',
      token_endpoint_auth_methods_supported: ['client_secret_basic'],
    }),
    false,
  )
})

/**
 * Start a local server that answers with `status`, and send the module's https requests to it.
 * `received` resolves once the module has the first response, and `closed` when the server sees
 * that connection end.
 */
async function serveLocalDocument(
  context: TestContext,
  status: number,
): Promise<{ received: Promise<void>; closed: Promise<void> }> {
  const server = http.createServer()
  const closed = new Promise<void>((resolve) => {
    server.on('request', (_request, response) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      const writing = setInterval(() => response.write(' '), 20)
      response.on('close', () => {
        clearInterval(writing)
        resolve()
      })
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  context.after(() => {
    server.closeAllConnections()
    server.close()
  })

  const { port } = server.address() as AddressInfo
  const received = new Promise<void>((resolve) => {
    // The real lookup refuses loopback addresses, so leave it out here.
    const localGet = (
      _url: string,
      options: https.RequestOptions,
      callback: (response: http.IncomingMessage) => void,
    ) =>
      http.get(
        { host: '127.0.0.1', port, timeout: options.timeout, agent: false },
        (response) => {
          callback(response)
          resolve()
        },
      )
    context.mock.method(https, 'get', localGet as typeof https.get)
  })
  return { received, closed }
}

for (const status of [200, 404]) {
  test(
    `a metadata fetch answered with ${status} ends within its total time limit`,
    { timeout: 5_000 },
    async (context) => {
      const { received, closed } = await serveLocalDocument(context, status)
      context.mock.timers.enable({ apis: ['setTimeout'] })

      const fetched = assert.rejects(
        fetchClientMetadataDocument('https://example.com/client.json'),
        ClientMetadataError,
      )
      await received
      context.mock.timers.tick(10_000)

      await fetched
      await closed
    },
  )
}
