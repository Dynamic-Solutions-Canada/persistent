/**
 * Client ID Metadata Documents (CIMD): an assistant with no prior relationship
 * uses an https URL as its `client_id`, and publishes its name and redirect URIs
 * as JSON at that URL. We fetch it on first use and cache it.
 *
 * The URL is chosen by whoever calls /oauth/authorize, so this is an outbound
 * request a stranger picks. It is fenced accordingly: https on port 443 only, a
 * host that resolves to public addresses (checked at connect time, so a DNS
 * answer cannot change between the check and the connection), no redirects,
 * short time limits and a small size cap.
 */
import https from 'node:https'
import dns from 'node:dns'
import net from 'node:net'
import { z } from 'zod'

/** Longest the connection may sit idle. */
const FETCH_TIMEOUT_MS = 5_000
/** Longest a fetch may take in total, from the DNS lookup to the last byte. */
const FETCH_DEADLINE_MS = 10_000
const MAX_DOCUMENT_BYTES = 10 * 1024
/** Cache a document at most this long, whatever its Cache-Control says. */
const MAX_CACHE_MS = 24 * 60 * 60 * 1000
/** Cache a document this long when it sends no usable Cache-Control. */
const DEFAULT_CACHE_MS = 60 * 60 * 1000

/** Address ranges a metadata fetch may never connect to. */
const blockedAddresses = (() => {
  const list = new net.BlockList()
  const v4: Array<[string, number]> = [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
  ]
  for (const [address, prefix] of v4) list.addSubnet(address, prefix, 'ipv4')
  const v6: Array<[string, number]> = [
    ['::', 128],
    ['::1', 128],
    ['64:ff9b::', 96],
    ['100::', 64],
    ['2001:db8::', 32],
    ['fc00::', 7],
    ['fe80::', 10],
    ['ff00::', 8],
  ]
  for (const [address, prefix] of v6) list.addSubnet(address, prefix, 'ipv6')
  return list
})()

/** Whether an IP address is publicly routable (not private, loopback, link-local...). */
export function isPublicAddress(address: string): boolean {
  // An IPv4-mapped IPv6 address (::ffff:a.b.c.d) is judged by its IPv4 part.
  // (Listing ::ffff:0:0/96 in the BlockList instead would match every IPv4
  // address, because Node checks IPv4 against mapped IPv6 subnets too.)
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)
  if (mapped) return isPublicAddress(mapped[1]!)
  const family = net.isIP(address)
  if (family === 0) return false
  if (family === 6 && /^::ffff:/i.test(address)) return false
  return !blockedAddresses.check(address, family === 4 ? 'ipv4' : 'ipv6')
}

/**
 * Whether a `client_id` has the shape of a metadata document URL: https, default
 * port, a path, and no credentials, query or fragment.
 */
export function isClientMetadataUrl(clientId: string): boolean {
  if (!clientId.startsWith('https://')) return false
  let url: URL
  try {
    url = new URL(clientId)
  } catch {
    return false
  }
  return (
    url.protocol === 'https:' &&
    url.port === '' &&
    url.username === '' &&
    url.password === '' &&
    url.search === '' &&
    url.hash === '' &&
    url.pathname.length > 1 &&
    net.isIP(url.hostname.replace(/^\[|\]$/g, '')) === 0
  )
}

/** The fields we read from a metadata document; others are ignored. */
const clientMetadataDocumentSchema = z.object({
  client_id: z.string(),
  client_name: z.string().trim().min(1).max(200),
  redirect_uris: z.array(z.string().max(2000)).min(1).max(20),
  client_uri: z.string().max(2000).optional(),
  logo_uri: z.string().max(2000).optional(),
  token_endpoint_auth_method: z.string().optional(),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
})

/** A validated metadata document and how long it may be cached. */
export interface ClientMetadataDocument {
  name: string
  redirectUris: string[]
  clientUri: string | null
  logoUri: string | null
  expiresAt: Date
}

/** Thrown when a document cannot be fetched or is not acceptable. */
export class ClientMetadataError extends Error {}

/**
 * A DNS lookup for `https.request` that refuses any non-public answer, so the
 * address checked is the address connected to.
 */
const publicOnlyLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) {
      callback(error, '', 0)
      return
    }
    const list = addresses as dns.LookupAddress[]
    const blocked = list.find((entry) => !isPublicAddress(entry.address))
    if (list.length === 0 || blocked) {
      callback(
        new ClientMetadataError(
          'Client metadata host does not resolve to a public address.',
        ),
        '',
        0,
      )
      return
    }
    if (options.all) {
      callback(null, list as unknown as string, 0)
      return
    }
    callback(null, list[0]!.address, list[0]!.family)
  })
}

/** GET the document body, enforcing the time limits, size cap and no redirects. */
function fetchDocument(
  url: string,
): Promise<{ body: string; cacheControl: string | undefined }> {
  return new Promise((resolve, reject) => {
    const request = https.get(
      url,
      {
        lookup: publicOnlyLookup,
        timeout: FETCH_TIMEOUT_MS,
        headers: { accept: 'application/json' },
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume()
          reject(
            new ClientMetadataError(
              `Client metadata document answered HTTP ${response.statusCode}.`,
            ),
          )
          return
        }
        let size = 0
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > MAX_DOCUMENT_BYTES) {
            request.destroy(
              new ClientMetadataError('Client metadata document is too large.'),
            )
            return
          }
          chunks.push(chunk)
        })
        response.on('end', () =>
          resolve({
            body: Buffer.concat(chunks).toString('utf8'),
            cacheControl: response.headers['cache-control'],
          }),
        )
        response.on('error', reject)
      },
    )
    request.on('timeout', () =>
      request.destroy(
        new ClientMetadataError('Client metadata document timed out.'),
      ),
    )
    request.on('error', reject)

    // Runs until the request closes, whatever the answer was.
    const deadline = setTimeout(
      () =>
        request.destroy(
          new ClientMetadataError('Client metadata document took too long.'),
        ),
      FETCH_DEADLINE_MS,
    )
    request.on('close', () => clearTimeout(deadline))
  })
}

/** How long to cache, from `Cache-Control: max-age`, within the fixed bounds. */
export function cacheLifetimeMs(cacheControl: string | undefined): number {
  if (!cacheControl) return DEFAULT_CACHE_MS
  if (/\bno-store\b|\bno-cache\b/i.test(cacheControl)) return 0
  const match = /\bmax-age=(\d+)/i.exec(cacheControl)
  if (!match) return DEFAULT_CACHE_MS
  return Math.min(Number(match[1]) * 1000, MAX_CACHE_MS)
}

/**
 * Whether a redirect URI is acceptable for an agent: https anywhere, or http on
 * a loopback host (a CLI or desktop assistant listening on this computer).
 */
export function isAcceptableRedirectUri(value: string): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.hash) return false
  if (url.protocol === 'https:') return true
  return (
    url.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  )
}

/**
 * Fetch and validate the metadata document a `client_id` URL names.
 *
 * @throws ClientMetadataError when it cannot be fetched, is malformed, names a
 *   different `client_id`, asks for a confidential client, or lists a redirect
 *   URI that is neither https nor loopback http.
 */
export async function fetchClientMetadataDocument(
  clientId: string,
): Promise<ClientMetadataDocument> {
  if (!isClientMetadataUrl(clientId)) {
    throw new ClientMetadataError('client_id is not a metadata document URL.')
  }
  const { body, cacheControl } = await fetchDocument(clientId)
  let json: unknown
  try {
    json = JSON.parse(body)
  } catch {
    throw new ClientMetadataError('Client metadata document is not JSON.')
  }
  const parsed = clientMetadataDocumentSchema.safeParse(json)
  if (!parsed.success) {
    throw new ClientMetadataError(
      'Client metadata document is missing client_name or redirect_uris.',
    )
  }
  const document = parsed.data
  if (document.client_id !== clientId) {
    throw new ClientMetadataError(
      'Client metadata document client_id does not match its URL.',
    )
  }
  if (!canAuthenticateAsPublicClient(document)) {
    throw new ClientMetadataError('Only public clients are supported.')
  }
  if (!document.redirect_uris.every(isAcceptableRedirectUri)) {
    throw new ClientMetadataError(
      'Client metadata document lists an unacceptable redirect URI.',
    )
  }
  return {
    name: document.client_name,
    redirectUris: document.redirect_uris,
    clientUri: httpsOrNull(document.client_uri),
    logoUri: httpsOrNull(document.logo_uri),
    expiresAt: new Date(Date.now() + cacheLifetimeMs(cacheControl)),
  }
}

/**
 * Whether a client can use our token endpoint without a secret (`none`, the only
 * method we advertise). A client may prefer another method and still list `none`
 * among those it supports: ChatGPT's document prefers `private_key_jwt` and
 * supports `none`, and follows the method our metadata offers.
 */
export function canAuthenticateAsPublicClient(document: {
  token_endpoint_auth_method?: string
  token_endpoint_auth_methods_supported?: string[]
}): boolean {
  if (
    document.token_endpoint_auth_method === undefined ||
    document.token_endpoint_auth_method === 'none'
  ) {
    return true
  }
  return (
    document.token_endpoint_auth_methods_supported?.includes('none') ?? false
  )
}

/** Keep an optional link only when it is https. */
function httpsOrNull(value: string | undefined): string | null {
  if (!value) return null
  try {
    return new URL(value).protocol === 'https:' ? value : null
  } catch {
    return null
  }
}
