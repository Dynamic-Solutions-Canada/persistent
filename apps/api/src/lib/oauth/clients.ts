/**
 * The OAuth clients store: assistants registered through Dynamic Client
 * Registration (RFC 7591) and assistants identified by a Client ID Metadata
 * Document URL, both kept as `OAuthClient` rows. Implements the MCP SDK's
 * `OAuthRegisteredClientsStore`, so the SDK's token, registration and
 * revocation handlers look clients up here.
 *
 * Every client is public: PKCE protects the code, and no client secret is
 * issued or checked, whatever a registration asks for.
 */
import crypto from 'node:crypto'
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js'
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js'
import { InvalidClientMetadataError } from '@modelcontextprotocol/sdk/server/auth/errors.js'
import type { OAuthClient } from '../../generated/prisma/client.js'
import { prisma } from '../prisma.js'
import { describeError, logger } from '../logger.js'
import { rateLimit } from '../rate-limit.js'
import {
  ClientMetadataError,
  fetchClientMetadataDocument,
  isAcceptableRedirectUri,
  isClientMetadataUrl,
} from './client-metadata-document.js'

/** Metadata-document fetches allowed per client host per 10 minutes. */
const METADATA_FETCHES_PER_HOST = 20

/** The SDK's client shape for a stored row. */
function toClientInformation(row: OAuthClient): OAuthClientInformationFull {
  return {
    client_id: row.id,
    client_name: row.name,
    redirect_uris: row.redirectUris,
    client_uri: row.clientUri ?? undefined,
    logo_uri: row.logoUri ?? undefined,
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  }
}

/**
 * The stored row for a metadata-document client, fetching or refreshing the
 * document when it is missing or its cache has expired. A refresh that fails
 * keeps serving the cached copy, so a client's brief outage does not break
 * tokens already issued to it; a first fetch that fails means no client.
 */
async function metadataDocumentClient(
  clientId: string,
): Promise<OAuthClient | null> {
  const cached = await prisma.oAuthClient.findUnique({
    where: { id: clientId },
  })
  if (
    cached &&
    cached.metadataExpiresAt &&
    cached.metadataExpiresAt.getTime() > Date.now()
  ) {
    return cached
  }

  const host = new URL(clientId).host
  if (
    !rateLimit(`oauth-cimd:${host}`, METADATA_FETCHES_PER_HOST, 10 * 60_000)
  ) {
    logger.warn('client metadata fetch rate limited', { host })
    return cached
  }

  try {
    const document = await fetchClientMetadataDocument(clientId)
    const data = {
      name: document.name,
      redirectUris: document.redirectUris,
      clientUri: document.clientUri,
      logoUri: document.logoUri,
      metadataExpiresAt: document.expiresAt,
    }
    return await prisma.oAuthClient.upsert({
      where: { id: clientId },
      create: { id: clientId, kind: 'METADATA_DOCUMENT', ...data },
      update: data,
    })
  } catch (error) {
    // The URL comes from an anonymous caller, so log its host only.
    logger.warn('client metadata fetch failed', {
      host,
      error:
        error instanceof ClientMetadataError
          ? error.message
          : describeError(error),
    })
    return cached
  }
}

/** Look up any client by id: a registration, or a metadata document URL. */
export async function findClient(
  clientId: string,
): Promise<OAuthClient | null> {
  if (clientId.length > 2000) return null
  if (isClientMetadataUrl(clientId)) return metadataDocumentClient(clientId)
  return prisma.oAuthClient.findFirst({
    where: { id: clientId, kind: 'REGISTERED' },
  })
}

/** The store the SDK's handlers use. */
export const clientsStore: OAuthRegisteredClientsStore = {
  async getClient(clientId) {
    const row = await findClient(clientId)
    return row ? toClientInformation(row) : undefined
  },

  /**
   * Register a public client. Redirect URIs must be https or loopback http, and a
   * name is required because the consent screen shows it.
   */
  async registerClient(metadata) {
    const name = metadata.client_name?.trim()
    if (!name || name.length > 200) {
      throw new InvalidClientMetadataError('client_name is required.')
    }
    if (
      metadata.redirect_uris.length === 0 ||
      metadata.redirect_uris.length > 20 ||
      !metadata.redirect_uris.every((uri) => isAcceptableRedirectUri(uri))
    ) {
      throw new InvalidClientMetadataError(
        'redirect_uris must be https, or http on a loopback host.',
      )
    }
    const row = await prisma.oAuthClient.create({
      data: {
        id: crypto.randomUUID(),
        kind: 'REGISTERED',
        name,
        redirectUris: metadata.redirect_uris.map(String),
        clientUri: httpsLink(metadata.client_uri),
        logoUri: httpsLink(metadata.logo_uri),
      },
    })
    logger.info('oauth client registered', { clientId: row.id })
    return {
      ...toClientInformation(row),
      client_id_issued_at: Math.floor(row.createdAt.getTime() / 1000),
    }
  },
}

/** Keep an optional link from a registration only when it is https. */
function httpsLink(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2000) return null
  try {
    return new URL(value).protocol === 'https:' ? value : null
  } catch {
    return null
  }
}
