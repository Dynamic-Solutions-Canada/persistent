/**
 * The integration API v1 contract (`/api/integration/v1`) and OAuth shapes, used
 * by the Home Assistant integration. Versioned separately from the web app's
 * internal API: a breaking change here ships as v2 beside v1, because installed
 * integrations update on their own schedule. See docs/home-assistant-integration.md.
 *
 * The Python client in integrations/home-assistant reads these shapes; change
 * both together.
 */
import { z } from 'zod'
import {
  MAX_SNOOZE_MINUTES,
  MAX_TODO_ITEMS,
  MAX_TODO_ITEM_TEXT,
  occurrenceStatusSchema,
  reminderTypeSchema,
} from './reminders.js'

/** The one scope v1 grants: read reminders and firings, create, complete and snooze. */
export const INTEGRATION_SCOPE = 'reminders'

// --- OAuth ---

/** What the consent page sends when the user approves (the authorize query, checked again). */
export const oauthApproveInputSchema = z.object({
  clientId: z.string().min(1).max(100),
  redirectUri: z.string().min(1).max(500),
  scope: z.string().max(200).optional(),
  state: z.string().max(1000).optional(),
  codeChallenge: z.string().min(43).max(128),
  codeChallengeMethod: z.literal('S256'),
})
export type OAuthApproveInput = z.infer<typeof oauthApproveInputSchema>

/** The consent page's description of the client asking, from the authorize query. */
export const oauthClientInfoSchema = z.object({
  clientId: z.string(),
  name: z.string(),
  scope: z.string(),
})
export type OAuthClientInfo = z.infer<typeof oauthClientInfoSchema>

/** One approval, as Settings > Connected apps lists it. No secrets. */
export const oauthGrantSchema = z.object({
  id: z.string(),
  clientId: z.string(),
  clientName: z.string(),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
})
export type OAuthGrantInfo = z.infer<typeof oauthGrantSchema>

// --- Integration API v1 ---

/** `GET /account`. Deliberately no email: Home Assistant needs only a stable id and a label. */
export const integrationAccountSchema = z.object({
  id: z.string(),
  displayName: z.string().nullable(),
})
export type IntegrationAccount = z.infer<typeof integrationAccountSchema>

export const integrationChecklistItemSchema = z.object({
  id: z.string(),
  text: z.string(),
  // Ticked on this firing; on a definition, ticked on a note (other definitions have no ticks).
  checked: z.boolean(),
})

/** A reminder's contents, as Home Assistant sees it. */
export const integrationReminderSchema = z.object({
  id: z.string(),
  title: z.string(),
  notes: z.string().nullable(),
  type: reminderTypeSchema,
  checklist: z.array(integrationChecklistItemSchema),
  // Medication reminders: one line per medicine, e.g. "Ibuprofen 200 mg".
  medications: z.array(z.string()),
  // Owned by someone else and shared with or assigned to this account.
  shared: z.boolean(),
  active: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
})
export type IntegrationReminder = z.infer<typeof integrationReminderSchema>

/** One firing of a reminder, with its reminder's contents. */
export const integrationFiringSchema = z.object({
  id: z.string(),
  reminderId: z.string(),
  status: occurrenceStatusSchema,
  scheduledFor: z.iso.datetime(),
  firedAt: z.iso.datetime().nullable(),
  snoozedUntil: z.iso.datetime().nullable(),
  escalatedAt: z.iso.datetime().nullable(),
  acknowledgedAt: z.iso.datetime().nullable(),
  reminder: integrationReminderSchema,
})
export type IntegrationFiring = z.infer<typeof integrationFiringSchema>

/**
 * `POST /reminders`. A focused create for automations: when is `at` (an exact
 * instant) or `inMinutes` from now, or now when neither is given. Everything else
 * takes the app's defaults for a new reminder.
 */
export const integrationCreateReminderSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    notes: z.string().trim().max(2000).optional(),
    checklist: z
      .array(z.string().trim().min(1).max(MAX_TODO_ITEM_TEXT))
      .max(MAX_TODO_ITEMS)
      .optional(),
    at: z.iso.datetime({ offset: true }).optional(),
    inMinutes: z.number().int().min(0).max(525_600).optional(),
    // Ring as an alarm until done, rather than the default persistent notification.
    alarm: z.boolean().optional(),
  })
  .refine((value) => value.at === undefined || value.inMinutes === undefined, {
    message: 'Give either at or inMinutes, not both.',
    path: ['inMinutes'],
  })
export type IntegrationCreateReminder = z.infer<
  typeof integrationCreateReminderSchema
>

/** `POST /firings/:id/snooze`. */
export const integrationSnoozeSchema = z.object({
  minutes: z.number().int().min(1).max(MAX_SNOOZE_MINUTES),
})

// --- Event stream (`GET /events`, WebSocket) ---

/** Events about one firing, each carrying the firing and its reminder's contents. */
export const integrationFiringEventTypes = [
  'reminder.fired',
  'reminder.refired',
  'reminder.escalated',
  'reminder.completed',
  'reminder.snoozed',
] as const
export type IntegrationFiringEventType =
  (typeof integrationFiringEventTypes)[number]

export const integrationEventSchema = z.discriminatedUnion('type', [
  // First message on every connection.
  z.object({ type: z.literal('hello'), accountId: z.string() }),
  z.object({
    type: z.enum(integrationFiringEventTypes),
    firing: integrationFiringSchema,
  }),
  z.object({
    type: z.enum(['reminder.created', 'reminder.updated']),
    reminder: integrationReminderSchema,
  }),
  z.object({ type: z.literal('reminder.deleted'), reminderId: z.string() }),
  // Something changed that the client should refetch (for example a share was revoked).
  z.object({ type: z.literal('resync') }),
  z.object({ type: z.literal('ping') }),
])
export type IntegrationEvent = z.infer<typeof integrationEventSchema>
