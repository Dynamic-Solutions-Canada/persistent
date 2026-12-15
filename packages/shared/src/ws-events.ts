/**
 * WebSocket event contract for the single per-user `/ws` channel.
 *
 * Events are invalidation hints, not auth proof: the web client uses them to
 * refresh TanStack Query caches (never poll). Sensitive data still loads over
 * guarded HTTP. See docs/data-event-contract.md.
 */
import { z } from 'zod'
import { occurrenceSchema } from './reminders.js'

export const wsEventSchema = z.discriminatedUnion('type', [
  // An occurrence became due and was fired by the scheduler.
  z.object({
    type: z.literal('occurrence.fired'),
    occurrence: occurrenceSchema,
  }),
  // An occurrence changed status (acknowledged, snoozed, escalated, missed).
  z.object({
    type: z.literal('occurrence.changed'),
    occurrence: occurrenceSchema,
  }),
  // A reminder definition was created/updated/deleted; refetch the list.
  z.object({
    type: z.literal('reminder.changed'),
    reminderId: z.string().nullable(),
  }),
  // One of this user's received shares was granted, changed, or revoked.
  z.object({ type: z.literal('share.changed') }),
  // A creator's assigned-reminder progress or invitation status changed.
  z.object({ type: z.literal('assignment.changed') }),
  // A share or assignment request to this user arrived, was withdrawn, or was
  // answered on another device: refetch GET /api/requests.
  z.object({ type: z.literal('request.changed') }),
  // An AI assistant was connected to or disconnected from this account: refetch
  // GET /api/oauth/grants.
  z.object({ type: z.literal('connectedApp.changed') }),
  // An announcement was dismissed on another device belonging to this account.
  z.object({ type: z.literal('announcement.viewed') }),
  // The account's own profile changed on another device (its time zone or a
  // preference): refetch GET /api/auth/me.
  z.object({ type: z.literal('account.changed') }),
  // Clear a shown notification across all of this user's open clients.
  z.object({ type: z.literal('dismiss'), occurrenceId: z.string() }),
  // Silence an escalation alarm across all clients: stop the alarm but keep the
  // occurrence nagging (distinct from `dismiss`, which clears it entirely).
  z.object({ type: z.literal('silence'), occurrenceId: z.string() }),
  // Heartbeat to keep proxies from closing idle sockets.
  z.object({ type: z.literal('ping') }),
])
export type WsEvent = z.infer<typeof wsEventSchema>
