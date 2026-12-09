/**
 * The MCP endpoint (Streamable HTTP, stateless) at `/mcp`.
 *
 * Authentication is a bearer token from our OAuth server and nothing else: this
 * route is mounted before the session resolver, so a session cookie is never
 * read here, and the bearer check exists only here, so a token can never reach
 * any `/api` route. Each POST builds a server for the token's user and answers
 * with JSON; GET and DELETE are 405 (no sessions, no server-initiated stream).
 *
 * A browser `Origin` that is not one of the app's own is refused (DNS rebinding
 * and cross-site calls); assistants call from their servers and send none.
 */
import { Router, type Request, type Response } from 'express'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js'
import { clientOrigins } from '../lib/env.js'
import { describeError, logger } from '../lib/logger.js'
import {
  MCP_PATH,
  mcpResourceUrl,
  protectedResourceMetadataUrl,
} from '../lib/oauth/config.js'
import { agentPrincipal, oauthProvider } from '../lib/oauth/tokens.js'
import { createMcpServer } from '../lib/mcp/server.js'
import { canonicalOnly } from './oauth.js'

export const mcpRouter = Router()

/** Refuse browser requests from other sites before anything else runs. */
function rejectForeignOrigin(
  request: Request,
  response: Response,
  next: () => void,
): void {
  const origin = request.get('origin')
  if (origin && !clientOrigins.includes(origin)) {
    response.status(403).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Origin not allowed.' },
      id: null,
    })
    return
  }
  next()
}

const bearer = requireBearerAuth({
  verifier: oauthProvider,
  resourceMetadataUrl: protectedResourceMetadataUrl,
  expectedResource: new URL(mcpResourceUrl),
})

/** Answer one JSON-RPC POST with a server built for this token's user. */
async function handlePost(request: Request, response: Response): Promise<void> {
  const principal = agentPrincipal(request.auth)
  if (!principal) {
    response.status(401).json({
      jsonrpc: '2.0',
      error: { code: -32001, message: 'Unauthorized.' },
      id: null,
    })
    return
  }
  const server = createMcpServer(principal, request.auth?.scopes ?? [])
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  response.on('close', () => {
    // Closing only releases this request's resources; log a failure rather than
    // letting it become an unhandled rejection that would stop the API.
    Promise.all([transport.close(), server.close()]).catch((error: unknown) =>
      logger.warn('mcp request cleanup failed', describeError(error)),
    )
  })
  try {
    await server.connect(transport)
    await transport.handleRequest(request, response, request.body)
  } catch (error) {
    logger.error('mcp request failed', describeError(error))
    if (!response.headersSent) {
      response.status(500).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Internal server error.' },
        id: null,
      })
    }
  }
}

/** No sessions and no server-initiated stream: only POST is meaningful. */
function methodNotAllowed(_request: Request, response: Response): void {
  response.setHeader('Allow', 'POST')
  response.status(405).json({
    jsonrpc: '2.0',
    error: { code: -32000, message: 'Method not allowed.' },
    id: null,
  })
}

mcpRouter.post(MCP_PATH, canonicalOnly, rejectForeignOrigin, bearer, handlePost)
mcpRouter.get(MCP_PATH, canonicalOnly, methodNotAllowed)
mcpRouter.delete(MCP_PATH, canonicalOnly, methodNotAllowed)
