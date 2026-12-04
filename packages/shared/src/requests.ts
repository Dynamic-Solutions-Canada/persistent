/**
 * Incoming requests: a share or an assignment offered to an existing account that
 * it has not accepted yet. A request grants nothing. The recipient sees only who
 * sent it and the reminder's title and type until accepting, which turns a share
 * request into a normal share and an assignment request into the assignee's own
 * reminder. Declining removes it. See docs/auth-architecture.md (Data isolation).
 */
import { z } from 'zod'
import { reminderTypeSchema } from './reminders.js'

export const requestKinds = ['share', 'assignment'] as const
export const requestKindSchema = z.enum(requestKinds)
export type RequestKind = (typeof requestKinds)[number]

/** One row of GET /api/requests. */
export const incomingRequestSchema = z.object({
  kind: requestKindSchema,
  /** The reminder id for a share request, the assignment id for an assignment. */
  id: z.string(),
  title: z.string(),
  type: reminderTypeSchema,
  /** A shared note rather than a reminder (never true for an assignment). */
  note: z.boolean().default(false),
  /** Display name, or email when the sender has no name. */
  fromName: z.string(),
  createdAt: z.iso.datetime(),
})
export type IncomingRequest = z.infer<typeof incomingRequestSchema>

/** Response for GET /api/requests, newest first. */
export const incomingRequestListSchema = z.object({
  requests: z.array(incomingRequestSchema),
})
export type IncomingRequestList = z.infer<typeof incomingRequestListSchema>

/** Body-less actions: POST /api/requests/:kind/:id/accept and .../decline. */
export const requestResponses = ['accept', 'decline'] as const
export type RequestResponse = (typeof requestResponses)[number]
