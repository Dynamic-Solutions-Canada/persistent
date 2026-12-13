/**
 * Apple Push Notification service delivery for the iOS app (docs/ios-architecture.md).
 *
 * Optional like FCM: without APNS_KEY_ID, APNS_KEY_FILE and APPLE_TEAM_ID this is a no-op, and
 * the app still arms its own alarms and refreshes when iOS lets it. Requests are signed with the
 * key (an ES256 token Apple accepts for an hour) and sent over one HTTP/2 connection per host,
 * which Apple asks senders to keep open rather than reconnect.
 */
import { readFile } from 'node:fs/promises'
import {
  connect,
  type ClientHttp2Session,
  type ClientHttp2Stream,
} from 'node:http2'
import { SignJWT, importPKCS8 } from 'jose'
import type { PushPayload } from '@persistent/shared'
import { prisma } from '../prisma.js'
import { env } from '../env.js'
import { logger } from '../logger.js'
import { APPLE_APP_ID } from '../apple-sign-in.js'
import {
  apnsMessage,
  apnsReason,
  classifyApns,
  type ApnsMessage,
} from './apns-message.js'

/** App Store and TestFlight installs, and builds run from Xcode, have separate services. */
const HOSTS = {
  APNS: 'https://api.push.apple.com',
  APNS_SANDBOX: 'https://api.sandbox.push.apple.com',
} as const

const SEND_TIMEOUT_MS = 10_000
const IDLE_MS = 5 * 60_000
/** Apple refuses a token over an hour old, and one renewed more than every 20 minutes. */
const TOKEN_MS = 50 * 60_000

export function isApnsConfigured(): boolean {
  return Boolean(env.APNS_KEY_ID && env.APNS_KEY_FILE && env.APPLE_TEAM_ID)
}

let providerToken: { value: string; madeAt: number } | null = null

/** A signed token, or null when the key cannot be used (logged): push is only a backup. */
async function getProviderToken(now = Date.now()): Promise<string | null> {
  if (providerToken && now - providerToken.madeAt < TOKEN_MS)
    return providerToken.value
  try {
    const key = await importPKCS8(
      await readFile(env.APNS_KEY_FILE as string, 'utf8'),
      'ES256',
    )
    const value = await new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: env.APNS_KEY_ID as string })
      .setIssuer(env.APPLE_TEAM_ID as string)
      .setIssuedAt(Math.floor(now / 1000))
      .sign(key)
    providerToken = { value, madeAt: now }
    return value
  } catch (error) {
    // Safe to log whole: it names the file or the key format, never the key.
    logger.warn('apns auth failed', { error: String(error) })
    return null
  }
}

const sessions = new Map<string, ClientHttp2Session>()

/** The open connection to `host`, or a new one. It never keeps the process alive. */
function sessionFor(host: string): ClientHttp2Session {
  const open = sessions.get(host)
  if (open && !open.closed && !open.destroyed) return open
  const session = connect(host)
  const forget = () => {
    if (sessions.get(host) === session) sessions.delete(host)
  }
  session.on('close', forget)
  session.on('goaway', forget)
  // Each request reports its own failure; this only stops the event from ending the process.
  session.on('error', forget)
  session.setTimeout(IDLE_MS, () => session.close())
  session.unref()
  sessions.set(host, session)
  return session
}

/** Send one message. Resolves with Apple's answer; status 0 means it never came. */
export function sendApns(
  host: string,
  deviceToken: string,
  message: ApnsMessage,
  authorization: string,
  timeoutMs = SEND_TIMEOUT_MS,
): Promise<{ status: number; reason?: string | undefined }> {
  return new Promise((resolve) => {
    const session = sessionFor(host)
    let request: ClientHttp2Stream
    try {
      request = session.request({
        ':method': 'POST',
        ':path': `/3/device/${deviceToken}`,
        authorization: `bearer ${authorization}`,
        'apns-topic': APPLE_APP_ID,
        ...message.headers,
      })
    } catch (error) {
      // The connection ended between being chosen and being used.
      logger.warn('apns delivery error', { error: String(error) })
      resolve({ status: 0 })
      return
    }
    let status = 0
    let body = ''
    request.setEncoding('utf8')
    // A connection that does not answer is given up whole: closing only this stream would wait
    // for it, and the next send would use it again.
    const timeout = setTimeout(() => session.destroy(), timeoutMs)
    request.on('response', (headers) => {
      status = Number(headers[':status'] ?? 0)
    })
    request.on('data', (chunk: string) => {
      body += chunk
    })
    request.on('error', (error) => {
      // Only connection failures land here, which name no device and no content.
      logger.warn('apns delivery error', { error: String(error) })
    })
    request.on('close', () => {
      clearTimeout(timeout)
      resolve({ status, reason: apnsReason(body) })
    })
    request.end(message.body)
  })
}

/** Reach all of a user's iPhones and iPads; forget the ones Apple says are gone. */
export async function sendApnsPush(
  userId: string,
  payload: PushPayload,
): Promise<void> {
  if (!isApnsConfigured()) return
  const devices = await prisma.pushSubscription.findMany({
    where: { userId, kind: { in: ['APNS', 'APNS_SANDBOX'] } },
    select: { kind: true, endpoint: true, locale: true },
  })
  if (devices.length === 0) return

  const dead: string[] = []
  await Promise.all(
    devices.map(async ({ kind, endpoint, locale }) => {
      const host = HOSTS[kind as keyof typeof HOSTS]
      const message = apnsMessage(payload, locale)
      // At most twice: the second time only with a token signed afresh.
      for (let attempt = 0; attempt < 2; attempt++) {
        const token = await getProviderToken()
        if (!token) return
        const result = await sendApns(host, endpoint, message, token)
        const disposition = classifyApns(result.status, result.reason)
        if (disposition === 'ok') return
        if (disposition === 'prune') {
          dead.push(endpoint)
          return
        }
        if (disposition === 'tokenRefresh' && attempt === 0) {
          // Another send may have signed a new one already.
          if (providerToken?.value === token) providerToken = null
          continue
        }
        logger.warn('apns delivery failed', result)
        return
      }
    }),
  )

  if (dead.length > 0) {
    await prisma.pushSubscription.deleteMany({
      where: { userId, endpoint: { in: dead } },
    })
    logger.info(`pruned ${dead.length} dead APNs token(s)`)
  }
}
