/**
 * Ownership proofs that AI assistant directories fetch to confirm we control the
 * domain an MCP server is listed under (docs/agent-access-architecture.md):
 *
 * - `/.well-known/mcp-registry-auth`: the official MCP Registry's HTTP proof, a
 *   public Ed25519 key line for the `app.persistent-reminders` namespace.
 * - `/.well-known/openai-apps-challenge`: the ChatGPT plugin directory's token.
 * - `/.well-known/google-connected-apps`: the Google Connected Apps challenge.
 *
 * Each value is public and comes from the server environment; a proof that is not
 * configured answers 404. Served only on the canonical origin, with no redirect,
 * as the directories require.
 */
import { Router, type Response } from 'express'
import { env } from '../lib/env.js'
import { canonicalOnly } from './oauth.js'

export const directoryVerificationRouter = Router()

/**
 * Send one proof as given, or 404 when it is not configured.
 *
 * @param contentType The type the directory expects (plain text or JSON).
 */
function sendProof(
  response: Response,
  value: string | undefined,
  contentType: string,
): void {
  response.setHeader('Cache-Control', 'no-store')
  if (!value) {
    response.status(404).type('text/plain').send('Not configured.')
    return
  }
  response.setHeader('Content-Type', contentType)
  response.send(value)
}

directoryVerificationRouter.get(
  '/.well-known/mcp-registry-auth',
  canonicalOnly,
  (_request, response) =>
    sendProof(response, env.MCP_REGISTRY_AUTH, 'text/plain; charset=utf-8'),
)

directoryVerificationRouter.get(
  '/.well-known/openai-apps-challenge',
  canonicalOnly,
  (_request, response) =>
    sendProof(
      response,
      env.OPENAI_APPS_CHALLENGE?.trim(),
      'text/plain; charset=utf-8',
    ),
)

directoryVerificationRouter.get(
  '/.well-known/google-connected-apps',
  canonicalOnly,
  (_request, response) =>
    sendProof(
      response,
      env.GOOGLE_CONNECTED_APPS_CHALLENGE,
      'application/json',
    ),
)
