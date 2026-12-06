/**
 * The integration event stream (`/api/integration/v1/events`, WebSocket).
 *
 * Events are derived from the app's own per-user `broadcast`, never emitted by
 * call sites, so the stream reaches exactly the accounts the app's WebSocket
 * reaches (owners, share recipients, assignees) and cannot drift from it:
 *
 * - `occurrence.fired` becomes `reminder.fired`, `reminder.refired` (a snooze
 *   came due) or `reminder.escalated`.
 * - `occurrence.changed` becomes `reminder.completed`, `reminder.snoozed` or
 *   `reminder.escalated`, by the firing's new status.
 * - `reminder.changed` becomes `reminder.created`, `reminder.updated` or, when the
 *   reminder is no longer visible, `reminder.deleted`.
 * - `share.changed` and list-wide changes become `resync`.
 *
 * A share recipient hears about the owner's firings only as `reminder.changed`
 * (the app refetches), so for a shared reminder that broadcast is also checked
 * for a firing that just fired or was just completed (`projectSharedFirings`).
 *
 * The app broadcasts the same change more than once in places (for example a
 * snooze also sends `reminder.changed`, and a checklist tick re-sends the
 * firing), so each account's firing states and reminder versions are remembered
 * and repeats are dropped. The memory is seeded from the database when an
 * account's first stream opens (`seedAccount`), so a broadcast about something
 * that has not changed since is never reported as new. Projection is serialized
 * per account so events keep their order.
 *
 * Nothing is buffered for a disconnected client: it refetches on reconnect.
 * See docs/home-assistant-integration.md.
 */
import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, WebSocket } from 'ws'
import type {
  IntegrationEvent,
  IntegrationFiringEventType,
  Occurrence,
  WsEvent,
} from '@persistent/shared'
import type { Reminder as ReminderRow } from '../generated/prisma/client.js'
import { prisma } from './prisma.js'
import { toOccurrence } from './serializers.js'
import { occurrenceForActor } from './recipient-alert-state.js'
import { resolveIntegrationToken } from './integration-auth.js'
import { onGrantRevoked } from './oauth/server.js'
import {
  toIntegrationFiring,
  toIntegrationReminder,
} from './integration-serializers.js'
import { describeError, logger } from './logger.js'

export const INTEGRATION_EVENTS_PATH = '/api/integration/v1/events'

/** Remembered firing states and reminder versions per account, for de-duplication. */
const MEMORY_LIMIT = 2_000
/** A reminder first seen this soon after its creation reads as created, not edited. */
const CREATED_WINDOW_MS = 2 * 60_000
/** How recent a shared firing's fire or completion must be to raise an event. */
const SHARED_RECENT_MS = 2 * 60_000

interface StreamSocket extends WebSocket {
  userId?: string
  grantId?: string
  isAlive?: boolean
}

/** Per-account projection state, kept only while the account has a stream open. */
interface AccountState {
  firings: Map<string, string>
  reminders: Map<string, string>
  queue: Promise<void>
}

const sockets = new Set<StreamSocket>()
const accounts = new Map<string, AccountState>()

/** Remember `value` under `key`, evicting the oldest entry past the limit. Returns whether it changed. */
function remember(map: Map<string, string>, key: string, value: string) {
  if (map.get(key) === value) return false
  map.delete(key)
  map.set(key, value)
  if (map.size > MEMORY_LIMIT) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  return true
}

/** Send one event to every open stream of the account. */
function send(userId: string, event: IntegrationEvent): void {
  const message = JSON.stringify(event)
  for (const socket of sockets) {
    if (socket.userId === userId && socket.readyState === WebSocket.OPEN) {
      socket.send(message)
    }
  }
}

/**
 * Which firing event a fired or changed occurrence is, or null when the change
 * is not one HA triggers on (for example an undo back to fired, or a silence).
 */
export function classifyFiring(
  source: 'fired' | 'changed',
  occurrence: Pick<Occurrence, 'status' | 'firedAt' | 'lastNotifiedAt'>,
): IntegrationFiringEventType | null {
  if (occurrence.status === 'ESCALATED') return 'reminder.escalated'
  if (source === 'fired') {
    // `firedAt` is pinned to the first fire; a later `lastNotifiedAt` is a revival.
    const first = occurrence.firedAt ? Date.parse(occurrence.firedAt) : NaN
    const latest = occurrence.lastNotifiedAt
      ? Date.parse(occurrence.lastNotifiedAt)
      : NaN
    return latest > first ? 'reminder.refired' : 'reminder.fired'
  }
  switch (occurrence.status) {
    case 'ACKNOWLEDGED':
      return 'reminder.completed'
    case 'SNOOZED':
      return 'reminder.snoozed'
    default:
      return null
  }
}

/** Project one firing broadcast into an event for the account. */
async function projectFiring(
  userId: string,
  state: AccountState,
  source: 'fired' | 'changed',
  occurrence: Occurrence,
): Promise<void> {
  const type = classifyFiring(source, occurrence)
  if (!type) return

  // The same transition can be broadcast twice; a revival changes lastNotifiedAt.
  const key = `${type}:${occurrence.lastNotifiedAt ?? ''}`
  if (!remember(state.firings, occurrence.id, key)) return

  const reminder = await prisma.reminder.findFirst({
    where: {
      id: occurrence.reminderId,
      OR: [{ userId }, { shares: { some: { recipientId: userId } } }],
    },
  })
  if (!reminder) return
  send(userId, {
    type,
    firing: toIntegrationFiring(occurrence, reminder, userId),
  })
}

/**
 * For a reminder shared with `userId`, raise the fire or completion the owner's
 * side just made, as this recipient sees it. Only recent transitions count, so a
 * stream that opens later never replays old firings.
 */
async function projectSharedFirings(
  userId: string,
  state: AccountState,
  reminder: ReminderRow,
): Promise<void> {
  const since = new Date(Date.now() - SHARED_RECENT_MS)
  const rows = await prisma.reminderOccurrence.findMany({
    where: {
      reminderId: reminder.id,
      OR: [
        { lastNotifiedAt: { gte: since } },
        { acknowledgedAt: { gte: since } },
      ],
    },
    include: { recipientAlerts: { where: { recipientId: userId } } },
    orderBy: { scheduledFor: 'desc' },
    take: 10,
  })
  for (const row of rows) {
    const personal = occurrenceForActor(row, userId, row.recipientAlerts[0])
    const occurrence = toOccurrence({ ...personal, reminder })
    if (personal.status === 'ACKNOWLEDGED') {
      await projectFiring(userId, state, 'changed', occurrence)
    } else if (personal.status === 'FIRED' || personal.status === 'ESCALATED') {
      await projectFiring(userId, state, 'fired', occurrence)
    }
  }
}

/** Project a reminder definition change into an event for the account. */
async function projectReminder(
  userId: string,
  state: AccountState,
  reminderId: string,
): Promise<void> {
  const reminder = await prisma.reminder.findFirst({
    where: {
      id: reminderId,
      OR: [{ userId }, { shares: { some: { recipientId: userId } } }],
    },
  })

  if (!reminder) {
    // Deleted, or no longer shared with this account: either way it is gone from view.
    if (!remember(state.reminders, reminderId, 'deleted')) return
    send(userId, { type: 'reminder.deleted', reminderId })
    return
  }

  if (reminder.userId !== userId) {
    await projectSharedFirings(userId, state, reminder)
  }

  // Many broadcasts (a fire, a recipient's snooze, a tick) leave the definition
  // unchanged. Anything known since the stream opened is in memory, so a reminder
  // the memory has never seen is new to this account: created, or just shared.
  const known = state.reminders.has(reminder.id)
  if (!remember(state.reminders, reminder.id, reminder.updatedAt.toISOString()))
    return
  const created =
    !known && Date.now() - reminder.createdAt.getTime() < CREATED_WINDOW_MS
  send(userId, {
    type: created ? 'reminder.created' : 'reminder.updated',
    reminder: toIntegrationReminder(reminder, userId),
  })
}

/** Turn one app broadcast into zero or one integration event. */
async function project(
  userId: string,
  state: AccountState,
  event: WsEvent,
): Promise<void> {
  switch (event.type) {
    case 'occurrence.fired':
      return projectFiring(userId, state, 'fired', event.occurrence)
    case 'occurrence.changed':
      return projectFiring(userId, state, 'changed', event.occurrence)
    case 'reminder.changed':
      if (event.reminderId) {
        return projectReminder(userId, state, event.reminderId)
      }
      send(userId, { type: 'resync' })
      return
    case 'share.changed':
      send(userId, { type: 'resync' })
      return
    default:
      return
  }
}

/**
 * Feed one app broadcast to the account's integration streams. Called by
 * `realtime.broadcast`; cheap when the account has no stream open.
 */
export function publishToIntegrations(userId: string, event: WsEvent): void {
  const state = accounts.get(userId)
  if (!state) return
  state.queue = state.queue
    .then(() => project(userId, state, event))
    .catch((error) => {
      logger.warn('integration event projection failed', {
        error: describeError(error),
      })
    })
}

/** Close every stream of an account, for example after it was deleted. */
export function closeAccountStreams(userId: string): void {
  for (const socket of sockets) {
    if (socket.userId === userId) socket.close(4401, 'account closed')
  }
}

/**
 * The key `projectFiring` would remember for a firing in its current state, so a
 * seeded firing matches the next broadcast about it. Null when it raises nothing.
 */
function firingKey(occurrence: Occurrence): string | null {
  const source = occurrence.status === 'SNOOZED' ? 'changed' : 'fired'
  const type = classifyFiring(source, occurrence)
  return type ? `${type}:${occurrence.lastNotifiedAt ?? ''}` : null
}

/**
 * Fill an account's memory with what it can already see: every visible reminder's
 * version and every active firing's state, as this account sees it.
 */
async function seedAccount(userId: string, state: AccountState): Promise<void> {
  const visible = {
    OR: [{ userId }, { shares: { some: { recipientId: userId } } }],
  }
  const reminders = await prisma.reminder.findMany({
    where: visible,
    select: { id: true, updatedAt: true },
    orderBy: { updatedAt: 'desc' },
    take: MEMORY_LIMIT,
  })
  // Oldest first, so the newest survive if the memory ever overflows.
  for (const reminder of reminders.reverse()) {
    remember(state.reminders, reminder.id, reminder.updatedAt.toISOString())
  }

  const firings = await prisma.reminderOccurrence.findMany({
    where: {
      status: { in: ['FIRED', 'ESCALATED', 'SNOOZED'] },
      reminder: visible,
    },
    include: {
      reminder: true,
      recipientAlerts: { where: { recipientId: userId } },
    },
    take: MEMORY_LIMIT,
  })
  for (const row of firings) {
    const personal = occurrenceForActor(row, userId, row.recipientAlerts[0])
    const key = firingKey(toOccurrence({ ...personal, reminder: row.reminder }))
    if (key) remember(state.firings, row.id, key)
  }
}

/** Refuse an upgrade with a bare HTTP status. */
function refuse(socket: Duplex, status: string): void {
  socket.write(`HTTP/1.1 ${status}\r\n\r\n`)
  socket.destroy()
}

/** Register an authenticated stream and say hello. */
function open(socket: StreamSocket, userId: string, grantId: string): void {
  socket.userId = userId
  socket.grantId = grantId
  socket.isAlive = true
  sockets.add(socket)
  if (!accounts.has(userId)) {
    const state: AccountState = {
      firings: new Map(),
      reminders: new Map(),
      queue: Promise.resolve(),
    }
    // Broadcasts queue behind the seed, so none is judged against an empty memory.
    state.queue = seedAccount(userId, state).catch((error) => {
      logger.warn('integration stream seed failed', {
        error: describeError(error),
      })
    })
    accounts.set(userId, state)
  }

  socket.on('pong', () => {
    socket.isAlive = true
  })
  socket.on('close', () => {
    sockets.delete(socket)
    const stillOpen = [...sockets].some((other) => other.userId === userId)
    if (!stillOpen) accounts.delete(userId)
  })
  // The stream is one-way; anything a client sends is ignored.
  socket.send(JSON.stringify({ type: 'hello', accountId: userId }))
}

/**
 * Serve the event stream on the HTTP server's upgrade path. Authenticates the
 * upgrade by bearer token, pings every 30 seconds, and closes a grant's streams
 * when it is revoked.
 *
 * @returns A function that stops the stream server.
 */
export function attachIntegrationEvents(server: Server): () => void {
  const wss = new WebSocketServer({ noServer: true })

  server.on('upgrade', (request: IncomingMessage, socket, head) => {
    if (
      !request.url ||
      new URL(request.url, 'http://localhost').pathname !==
        INTEGRATION_EVENTS_PATH
    ) {
      return
    }
    resolveIntegrationToken(request)
      .then((owner) => {
        if (!owner) {
          refuse(socket, '401 Unauthorized')
          return
        }
        wss.handleUpgrade(request, socket, head, (ws) => {
          open(ws as StreamSocket, owner.userId, owner.grantId)
        })
      })
      .catch((error) => {
        logger.warn('integration stream auth failed', {
          error: describeError(error),
        })
        socket.destroy()
      })
  })

  // Heartbeat: drop streams that stop answering, ping the rest.
  const heartbeat = setInterval(() => {
    for (const socket of sockets) {
      if (socket.isAlive === false) {
        socket.terminate()
        continue
      }
      socket.isAlive = false
      socket.ping()
    }
  }, 30_000)
  heartbeat.unref()

  // A revoked grant's streams close at once; 4401 tells the client to re-authenticate.
  const unsubscribe = onGrantRevoked((grantId) => {
    for (const socket of sockets) {
      if (socket.grantId === grantId) socket.close(4401, 'revoked')
    }
  })

  return () => {
    clearInterval(heartbeat)
    unsubscribe()
    wss.close()
  }
}
