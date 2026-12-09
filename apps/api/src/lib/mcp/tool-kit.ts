/**
 * The wrapper every MCP tool runs through: scope check, per-connection rate
 * limits, error translation and logging. Tools return plain objects; this turns
 * them into MCP results and turns an `HttpError` into an actionable tool error
 * (never a bare "Bad Request"), so an assistant can correct itself.
 */
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { AgentScope } from '@persistent/shared'
import { HttpError } from '../http-error.js'
import { describeError, logger } from '../logger.js'
import { rateLimit } from '../rate-limit.js'
import type { AgentPrincipal } from '../oauth/tokens.js'

/** Tool calls allowed per connection per minute. */
const CALLS_PER_MINUTE = 120
/** Write tool calls allowed per connection per minute. */
const WRITES_PER_MINUTE = 60
/** Reminders an assistant may create per connection per hour. */
export const CREATES_PER_HOUR = 50

/** Who is calling and what their token allows. */
export interface ToolContext {
  principal: AgentPrincipal
  scopes: readonly string[]
}

/** A tool's access level: read tools need read scope, write tools write scope. */
export type ToolKind = 'read' | 'write'

/** An error a tool raises to tell the assistant what to do differently. */
export class ToolInputError extends Error {}

/** Whether the token's scopes allow this kind of tool (write implies read). */
function allows(scopes: readonly string[], kind: ToolKind): boolean {
  const write: AgentScope = 'reminders:write'
  const read: AgentScope = 'reminders:read'
  return kind === 'write'
    ? scopes.includes(write)
    : scopes.includes(read) || scopes.includes(write)
}

/** A text result holding JSON. */
function jsonResult(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] }
}

/** An error result the assistant can read and act on. */
function errorResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] }
}

/**
 * Count one use against a per-connection limit.
 *
 * @param key Distinguishes the limit (calls, writes, new reminders).
 * @returns null when within the limit, otherwise the message to give the assistant.
 */
function useLimit(
  context: ToolContext,
  key: string,
  max: number,
  windowMs: number,
): string | null {
  if (rateLimit(`mcp:${key}:${context.principal.grantId}`, max, windowMs)) {
    return null
  }
  logger.warn('mcp rate limit reached', {
    grantId: context.principal.grantId,
    limit: key,
  })
  const minutes = Math.ceil(windowMs / 60_000)
  return `Rate limit reached: at most ${max} ${key} per ${minutes} minute${minutes === 1 ? '' : 's'} for this connection. Wait and try again.`
}

/**
 * Inside a tool body: count one use against a per-connection limit, failing the
 * call with an explanation when it is exhausted. Call it after the input has
 * been validated, so rejected calls do not spend the allowance.
 */
export function assertWithinLimit(
  context: ToolContext,
  key: string,
  max: number,
  windowMs: number,
): void {
  const exceeded = useLimit(context, key, max, windowMs)
  if (exceeded) throw new ToolInputError(exceeded)
}

/**
 * Run a tool body with the shared checks.
 *
 * @param name The tool name, for logs.
 * @param kind Read or write, for the scope check and the write limit.
 * @param run The tool body; its return value becomes the JSON result.
 */
export async function runTool(
  context: ToolContext,
  name: string,
  kind: ToolKind,
  run: () => Promise<unknown>,
): Promise<CallToolResult> {
  if (!allows(context.scopes, kind)) {
    return errorResult(
      kind === 'write'
        ? 'This connection can only read reminders. Ask the user to reconnect and allow changes.'
        : 'This connection is not allowed to read reminders.',
    )
  }
  const limited =
    useLimit(context, 'calls', CALLS_PER_MINUTE, 60_000) ??
    (kind === 'write'
      ? useLimit(context, 'writes', WRITES_PER_MINUTE, 60_000)
      : null)
  if (limited) return errorResult(limited)

  try {
    const value = await run()
    logger.info('mcp tool call', {
      grantId: context.principal.grantId,
      tool: name,
      outcome: 'ok',
    })
    return jsonResult(value)
  } catch (error) {
    if (error instanceof HttpError || error instanceof ToolInputError) {
      logger.info('mcp tool call', {
        grantId: context.principal.grantId,
        tool: name,
        outcome: error instanceof HttpError ? error.statusCode : 'input',
      })
      return errorResult(error.message)
    }
    logger.error('mcp tool failed', {
      grantId: context.principal.grantId,
      tool: name,
      ...describeError(error),
    })
    return errorResult(
      'Persistent could not complete this request because of a server error. Try again shortly.',
    )
  }
}
