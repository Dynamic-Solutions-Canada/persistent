/**
 * Holds the process-wide WsHub so both the scheduler and route handlers can
 * broadcast without threading the hub through every call site.
 */
import type { WsHub } from './ws-hub.js'
import type { WsEvent } from '@persistent/shared'
import { publishToIntegrations } from './integration-events.js'

let hub: WsHub | null = null

export function setHub(value: WsHub): void {
  hub = value
}

/** Send an event to the user's app clients, and project it onto their integration streams. */
export function broadcast(userId: string, event: WsEvent): void {
  hub?.broadcast(userId, event)
  publishToIntegrations(userId, event)
}
