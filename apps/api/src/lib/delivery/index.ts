/**
 * Native push dispatcher: FCM for Android and APNs for iOS, each the server's backup for the
 * alarms the device arms itself. The escalation email channel targets a contact separately.
 */
import type { PushPayload } from '@persistent/shared'
import { sendApnsPush } from './apns-push.js'
import { sendFcmPush, isFcmConfigured } from './fcm-push.js'

export { isFcmConfigured }

/** Deliver a push payload to all of a user's registered phones and tablets. */
export async function dispatchToUser(
  userId: string,
  payload: PushPayload,
): Promise<void> {
  // Neither service waits for, or is stopped by, a failure of the other.
  const results = await Promise.allSettled([
    sendFcmPush(userId, payload),
    sendApnsPush(userId, payload),
  ])
  for (const result of results)
    if (result.status === 'rejected') throw result.reason
}

/**
 * Nudge the user's native devices to resync their on-device alarms.
 * Used on reminder edits, which have no self-contained fire/dismiss payload but
 * still change what a device should schedule/show. Native devices with a live
 * bridge resync on this; the on-device alarm
 * plus the fire/dismiss pushes remain the backstop while the app is fully closed.
 */
export async function nudgeNativeSync(userId: string): Promise<void> {
  await dispatchToUser(userId, { type: 'sync' })
}
