/**
 * Agent access: the OAuth consent request an AI assistant starts, and the
 * "connected apps" a user has approved. The assistant itself talks to the MCP
 * endpoint with a bearer token; these shapes are only for the web pages that
 * ask for and manage the user's approval. See docs/agent-access-architecture.md.
 */
import { z } from 'zod'

/** Every scope an assistant can be granted. */
export const agentScopes = ['reminders:read', 'reminders:write'] as const
export const agentScopeSchema = z.enum(agentScopes)
export type AgentScope = (typeof agentScopes)[number]

/** GET /api/oauth/requests/:id: what the consent page shows before Allow or Deny. */
export const consentRequestSchema = z.object({
  id: z.string(),
  /** The assistant's name, from its registration or metadata document. */
  clientName: z.string(),
  /** Its homepage, when it published one. */
  clientUri: z.string().nullable(),
  /**
   * The host the approval is sent back to, shown beside the name so a look-alike
   * name pointing somewhere unexpected is visible. A loopback host means an app on
   * this computer, such as a command-line assistant.
   */
  redirectHost: z.string(),
  scopes: z.array(agentScopeSchema),
  expiresAt: z.iso.datetime(),
})
export type ConsentRequest = z.infer<typeof consentRequestSchema>

/**
 * Response to POST /api/oauth/requests/:id/approve and .../deny: where the
 * browser goes next, back to the assistant with a code or an error.
 */
export const consentDecisionSchema = z.object({
  redirectTo: z.string(),
})
export type ConsentDecision = z.infer<typeof consentDecisionSchema>

/** One row of GET /api/oauth/grants: an assistant the user has connected. */
export const connectedAppSchema = z.object({
  id: z.string(),
  clientName: z.string(),
  clientUri: z.string().nullable(),
  scopes: z.array(agentScopeSchema),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
})
export type ConnectedApp = z.infer<typeof connectedAppSchema>

/** Response for GET /api/oauth/grants, most recently connected first. */
export const connectedAppListSchema = z.object({
  apps: z.array(connectedAppSchema),
  /**
   * The address an assistant connects to. Sent by the server because a native
   * host's page may not be served from the public origin.
   */
  mcpUrl: z.string(),
})
export type ConnectedAppList = z.infer<typeof connectedAppListSchema>
