/**
 * Single reconnecting WebSocket to /ws. Validates each event with the shared
 * Zod schema and turns it into a TanStack Query cache invalidation (the event
 * is an invalidation hint, not data). See docs/data-event-contract.md.
 */
import { wsEventSchema, type WsEvent } from '@persistent/shared'
import { queryClient, queryKeys } from './queryClient.js'

let socket: WebSocket | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let started = false

// Extra listeners (beyond cache invalidation), e.g. the native layer re-syncing
// on-device alarms when reminders/occurrences change, so the device stays live.
type WsListener = (event: WsEvent) => void
const listeners = new Set<WsListener>()

export function subscribeWs(listener: WsListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function wsUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocol}//${window.location.host}/ws`
}

function handleEvent(event: WsEvent): void {
  switch (event.type) {
    case 'announcement.viewed':
      void queryClient.invalidateQueries({ queryKey: queryKeys.announcements })
      break
    case 'account.changed':
      // The profile holds the account's time zone, which every schedule on
      // this device is read in, so a change made elsewhere must arrive here.
      void queryClient.invalidateQueries({ queryKey: queryKeys.auth })
      break
    case 'occurrence.fired':
    case 'occurrence.changed':
      void queryClient.invalidateQueries({
        queryKey: queryKeys.occurrencesActive,
      })
      void queryClient.invalidateQueries({
        queryKey: queryKeys.occurrencesUpcoming,
      })
      void queryClient.invalidateQueries({
        queryKey: queryKeys.occurrencesHistory,
      })
      // The list shows each reminder's latest-occurrence status, so refresh it too.
      void queryClient.invalidateQueries({ queryKey: queryKeys.reminders })
      break
    case 'reminder.changed':
      void queryClient.invalidateQueries({ queryKey: queryKeys.reminders })
      void queryClient.invalidateQueries({ queryKey: queryKeys.receivedShares })
      void queryClient.invalidateQueries({
        queryKey: queryKeys.occurrencesActive,
      })
      void queryClient.invalidateQueries({
        queryKey: queryKeys.occurrencesUpcoming,
      })
      void queryClient.invalidateQueries({
        queryKey: queryKeys.occurrencesHistory,
      })
      break
    case 'share.changed':
      // Remove old content immediately: this event may mean access was revoked.
      queryClient.setQueryData(queryKeys.receivedShares, [])
      void queryClient.invalidateQueries({ queryKey: queryKeys.receivedShares })
      void queryClient.invalidateQueries({ queryKey: queryKeys.reminders })
      void queryClient.invalidateQueries({ queryKey: ['shares'] })
      void queryClient.resetQueries({ queryKey: ['occurrences'] })
      break
    case 'connectedApp.changed':
      void queryClient.invalidateQueries({ queryKey: queryKeys.connectedApps })
      break
    case 'request.changed':
      void queryClient.invalidateQueries({ queryKey: queryKeys.requests })
      break
    case 'assignment.changed':
      void queryClient.invalidateQueries({
        queryKey: queryKeys.assignmentsSent,
      })
      void queryClient.invalidateQueries({
        queryKey: queryKeys.assignmentsReceived,
      })
      break
    case 'dismiss':
      // Another device acked/snoozed/deleted: clear any OS notification we're
      // showing for it (web/PWA). Native clients also cancel via nativeSync.
      closeDeviceNotification(event.occurrenceId)
      break
    case 'silence':
      // Another device silenced the escalation: the occurrence is still active,
      // so just refresh the feed. The SW gets its own `silence` push to downgrade
      // the shown notification; native handles it in nativeSync.
      void queryClient.invalidateQueries({
        queryKey: queryKeys.occurrencesActive,
      })
      void queryClient.invalidateQueries({ queryKey: queryKeys.reminders })
      break
    case 'ping':
      break
  }
  for (const listener of listeners) {
    try {
      listener(event)
    } catch {
      // a listener failure must not break event handling
    }
  }
}

/** Close any service-worker notification tagged with this occurrence id. */
function closeDeviceNotification(occurrenceId: string): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator))
    return
  navigator.serviceWorker.ready
    .then((registration) =>
      registration.getNotifications({ tag: occurrenceId }),
    )
    .then((list) => list.forEach((n) => n.close()))
    .catch(() => {})
}

function connect(): void {
  socket = new WebSocket(wsUrl())
  socket.onopen = () => {
    // Catch edits missed while the socket was disconnected, including owned notes.
    void queryClient.invalidateQueries({ queryKey: queryKeys.reminders })
    void queryClient.invalidateQueries({ queryKey: queryKeys.announcements })
    // Recheck grants after reconnect: access can be revoked while this device
    // was offline, and a missed invalidation cannot authorize a cached view.
    queryClient.setQueryData(queryKeys.receivedShares, [])
    void queryClient.resetQueries({ queryKey: ['occurrences'] })
    void queryClient.invalidateQueries({ queryKey: ['shares'] })
    void queryClient.invalidateQueries({ queryKey: ['assignments'] })
  }
  socket.onmessage = (message) => {
    try {
      const parsed = wsEventSchema.safeParse(JSON.parse(message.data as string))
      if (parsed.success) handleEvent(parsed.data)
    } catch {
      // ignore malformed frames
    }
  }
  socket.onclose = scheduleReconnect
  socket.onerror = () => socket?.close()
}

function scheduleReconnect(): void {
  if (reconnectTimer) return
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    if (started) connect()
  }, 3_000)
}

/** Open the connection (idempotent). Call once the user is signed in. */
export function startWs(): void {
  if (started) return
  started = true
  connect()
}

/** Close the connection and stop reconnecting. Call on sign-out. */
export function stopWs(): void {
  started = false
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  socket?.close()
  socket = null
}
