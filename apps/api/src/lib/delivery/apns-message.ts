/**
 * What an iPhone or iPad is sent through Apple (APNs), and what Apple's answers mean. Pure, so
 * the rules are tested without a key or a connection (`apns-push.ts` sends).
 *
 * Nearly every event is the same silent wake: the app fetches its alarms itself, so no reminder
 * text passes through Apple, and an alert the device already armed is never shown twice. Only a
 * share or assignment request is an alert, because nothing on the device knows of it.
 *
 * iOS delivers silent pushes when it sees fit, and never to an app the person force-quit. That
 * is acceptable here only because the alarms armed on the device are the guarantee.
 */
import type { PushPayload } from '@persistent/shared'
import { fcmData } from './fcm-data.js'

export interface ApnsMessage {
  headers: Record<string, string>
  body: string
}

/** How long Apple keeps a push for a device that is off or offline. */
const KEEP_SECONDS = 24 * 60 * 60

export function apnsMessage(
  payload: PushPayload,
  deviceLocale: unknown,
  now = Date.now(),
): ApnsMessage {
  const expiration = String(Math.floor(now / 1000) + KEEP_SECONDS)
  if (payload.type === 'request') {
    const { title, body } = fcmData(payload, deviceLocale)
    return {
      headers: {
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'apns-expiration': expiration,
      },
      // `path` is where a tap goes: Current, where the request is answered.
      body: JSON.stringify({
        aps: { alert: { title, body }, sound: 'default' },
        path: '/',
      }),
    }
  }
  return {
    headers: {
      'apns-push-type': 'background',
      // Apple refuses any other priority for a silent push.
      'apns-priority': '5',
      'apns-expiration': expiration,
      // Waiting wakes fold into one: each asks for the same thing.
      'apns-collapse-id': 'sync',
    },
    body: JSON.stringify({ aps: { 'content-available': 1 } }),
  }
}

/**
 * - `prune`        the token is dead or belongs to another app or environment: drop it.
 * - `tokenRefresh` Apple refused OUR signed token; sign a new one. Never prune here.
 * - `fail`         anything else is temporary or a fault of ours: log, keep the device.
 */
export type ApnsDisposition = 'ok' | 'prune' | 'tokenRefresh' | 'fail'

export function classifyApns(status: number, reason?: string): ApnsDisposition {
  if (status === 200) return 'ok'
  if (status === 410) return 'prune'
  if (
    status === 400 &&
    (reason === 'BadDeviceToken' || reason === 'DeviceTokenNotForTopic')
  )
    return 'prune'
  if (status === 403 && reason === 'ExpiredProviderToken') return 'tokenRefresh'
  return 'fail'
}

/** Apple's reason code, which is safe to log: it never repeats the token or the message. */
export function apnsReason(body: string): string | undefined {
  try {
    const reason: unknown = (JSON.parse(body) as { reason?: unknown }).reason
    return typeof reason === 'string' && /^[A-Za-z]{1,60}$/.test(reason)
      ? reason
      : undefined
  } catch {
    // An empty or non-JSON answer is represented by its status alone.
    return undefined
  }
}
