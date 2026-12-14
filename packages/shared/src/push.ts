/**
 * Native push subscription contracts. Browser notifications are unsupported;
 * FCM (Android) and APNs (iOS) are the server's backup for the alarms a device arms.
 */
import { z } from 'zod'
import { localeSchema } from './locales.js'

/** An iOS build run from Xcode registers with Apple's separate sandbox service. */
export const pushKinds = ['FCM', 'APNS', 'APNS_SANDBOX'] as const
export const pushKindSchema = z.enum(pushKinds)
export type PushKind = (typeof pushKinds)[number]

/** Body for POST /api/push/subscriptions. */
export const registerSubscriptionSchema = z.object({
  kind: pushKindSchema,
  token: z.string().min(1).max(4096),
  locale: localeSchema.optional(),
})
export type RegisterSubscriptionInput = z.infer<
  typeof registerSubscriptionSchema
>

/** Body for DELETE /api/push/subscriptions. */
export const unregisterSubscriptionSchema = z.object({
  endpointOrToken: z.string().min(1),
})
export type UnregisterSubscriptionInput = z.infer<
  typeof unregisterSubscriptionSchema
>

/** Response for GET /api/push/config. */
export const pushConfigSchema = z.object({
  fcmEnabled: z.boolean(),
})
export type PushConfig = z.infer<typeof pushConfigSchema>

/**
 * The push payload delivered to an Android device when an occurrence fires or
 * escalates. The native client uses `alarm`/`soundIntervalSeconds` to start the
 * foreground alarm service.
 */
export const pushPayloadSchema = z.object({
  // 'silence' downgrades a ringing escalation back to a soft nag (stop the alarm,
  // keep the reminder firing) without acknowledging or snoozing it.
  // 'request' tells the recipient someone offered them a share or an assignment.
  // It is an ordinary dismissible notification, never an alarm; older Android
  // hosts ignore the unknown type.
  type: z.enum(['fire', 'escalate', 'dismiss', 'sync', 'silence', 'request']),
  occurrenceId: z.string().optional(),
  reminderId: z.string().optional(),
  title: z.string().optional(),
  body: z.string().optional(),
  /** Internal/transitional literal body. FCM strips this duplicate and emits bodyRange instead. */
  baseBody: z.string().optional(),
  /** FCM only: UTF-16 start:length of the literal base body within localized legacy body. */
  bodyRange: z
    .string()
    .regex(/^\d+:\d+$/)
    .optional(),
  locale: localeSchema.optional(),
  /**
   * FCM only: the account the push is for, added per device by the encoder. Android
   * ignores a push that would show something unless it is signed in to this account.
   */
  accountId: z.string().optional(),
  // 'request' only: the sender's display name and the offered reminder's title.
  // The FCM encoder turns them into a title and body in the device's language.
  requestKind: z.enum(['share', 'assignment']).optional(),
  /** 'request' only: the shared item is a note, so the title says so. */
  requestNote: z.boolean().optional(),
  fromName: z.string().optional(),
  reminderTitle: z.string().optional(),
  alarm: z.boolean().optional(),
  soundIntervalSeconds: z.number().int().nullable().optional(),
  scheduledFor: z.iso.datetime().optional(),
  // The reminder has no schedule (`deviceAlarmSchema.unscheduled`). Unlike
  // `shadeProminence` it travels: an unscheduled firing is minted the moment the
  // reminder is saved, which is exactly when a phone that has not synced yet learns
  // of it from this push, and it would otherwise land outside its stack.
  unscheduled: z.boolean().optional(),
  // When the reminder was last edited (`deviceAlarmSchema.editedAtMs`), so a firing
  // learned from a push takes its place in its stack straight away.
  editedAtMs: z.number().optional(),
  // The reminder's own tone for whichever kind this push is (`soundChoiceSchema`,
  // flattened to two scalars because FCM data values are strings — an object would
  // arrive as "[object Object]"). Omitted when the reminder overrides nothing, so
  // the device uses its own tone exactly as before.
  //
  // Unlike `shadeProminence`, which the push path hard-codes to INHERIT because
  // getting it wrong is only visual, this has to travel: a fire/escalate push only
  // acts when the device has NO local alarm for the occurrence, which is precisely
  // when it has no other way to learn the reminder's tone.
  soundUri: z.string().optional(),
  soundTitle: z.string().optional(),
  nagSoundUri: z.string().optional(),
  nagSoundTitle: z.string().optional(),
})
export type PushPayload = z.infer<typeof pushPayloadSchema>
