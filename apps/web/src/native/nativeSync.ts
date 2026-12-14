/**
 * Native sync: keep on-device exact alarms in step with the server. In the
 * Android and iOS apps this schedules the alarms that actually fire (offline,
 * full-screen, looping sound), drains acks the user made natively, and — for
 * live updates — re-syncs whenever a WS event says reminders/occurrences
 * changed, plus on app resume. No-op on the web.
 *
 * This is the JS half of the "device-scheduled + server backup" model and is
 * bundled into the web app (what Capacitor loads), so it must guard every native
 * call behind isNative().
 */
import { App } from '@capacitor/app'
import { PushNotifications } from '@capacitor/push-notifications'
import {
  type DeviceAgendaEntry,
  type DeviceAlarm,
  type Occurrence,
  type PushConfig,
  ESC_SUFFIX,
} from '@persistent/shared'
import { getLocale } from '../localization/localeState.js'
import { apiFetch } from '../lib/apiClient.js'
import { subscribeWs } from '../lib/wsClient.js'
import {
  AlarmPlugin,
  isNative,
  nativePlatform,
  type ScheduledAlarm,
} from './alarmBridge.js'
import { navigateApp } from './navTo.js'
import { SETTINGS_KEY } from '../lib/deviceStorage.js'

interface SyncResponse {
  serverTime: string
  timeZone: string
  occurrences: Occurrence[]
  // The exact alarms to arm, expanded server-side (single source of truth); we
  // only fill in the device-local sound URI from local settings.
  alarms: DeviceAlarm[]
  // The wider set the device may *list* without arming it — a week of firings plus
  // notes, for the Android Auto screen. Nothing here can ring.
  agenda: DeviceAgendaEntry[]
}

/** Read the user's chosen sound URIs from the persisted settings (no React here). */
function chosenSoundUri(
  kind: 'alarmSound' | 'notificationSound' | 'nagSound',
): string {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, { uri?: string }>
      return parsed[kind]?.uri ?? ''
    }
  } catch {
    /* ignore */
  }
  return ''
}

/** The device-default shade prominence (for reminders set to INHERIT). */
function defaultShadeMinimized(): boolean {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as { shadeProminence?: string }
      return parsed.shadeProminence === 'MINIMIZED'
    }
  } catch {
    /* ignore */
  }
  return false
}

/**
 * Fill a server-computed DeviceAlarm with the tone to play. All the
 * occurrence->alarm logic (fire time, escalation sub-alarm, silenceable, etc.)
 * is done once server-side (see apps/api/src/lib/device-alarms.ts).
 *
 * The reminder's own tone wins where it has one, and it travels with its title
 * because it may have been picked on a different device — native resolves the pair
 * and falls back rather than trusting the URI. Where the reminder says nothing, this
 * device's own setting applies, with no title: the URI came from this device's
 * picker, so it is authoritative here.
 */
function toScheduledAlarm(alarm: DeviceAlarm): ScheduledAlarm {
  const deviceUri = chosenSoundUri(
    alarm.soundKind === 'alarm' ? 'alarmSound' : 'notificationSound',
  )
  // Only the soft-notification path re-sounds, so an alarm carries no nag tone —
  // it loops one continuous tone until confirmed.
  const deviceNagUri =
    alarm.soundKind === 'alarm' ? '' : chosenSoundUri('nagSound')
  return {
    occurrenceId: alarm.occurrenceId,
    fireAtMs: alarm.fireAtMs,
    title: alarm.title,
    body: alarm.body,
    bodyTemplate: alarm.bodyTemplate,
    baseBody: alarm.baseBody,
    soundIntervalSeconds: alarm.soundIntervalSeconds,
    alarm: alarm.alarm,
    ongoing: alarm.ongoing,
    soundUri: alarm.sound?.uri ?? deviceUri,
    soundTitle: alarm.sound?.title ?? '',
    nagSoundUri: alarm.nagSound?.uri ?? deviceNagUri,
    nagSoundTitle: alarm.nagSound?.title ?? '',
    reminderId: alarm.reminderId,
    canSilence: alarm.canSilence,
    shadeProminence: alarm.shadeProminence,
    unscheduled: alarm.unscheduled ?? false,
    editedAtMs: alarm.editedAtMs ?? 0,
    // Absent from an older server, which keeps the two-tap guard.
    confirmDone: alarm.confirmDone ?? true,
  }
}

/** True from asking the host to move origin until it refuses (a success restarts the page). */
let originMoveInProgress = false

/**
 * Hold or release the origin mirror around a host origin move (`auth/useSessionMove.ts`).
 *
 * The Android host saves the public address and restarts its screen 250 ms later. A sync in
 * that gap mirrored `window.location.origin`, still the original address, over the saved one,
 * so the restart loaded the original address, which asked to move again: a restart loop.
 * Calls already sent before the hold reach the host ahead of the move, so they cannot.
 *
 * @param inProgress true just before asking the host to move, false when it refuses.
 */
export function setOriginMoveInProgress(inProgress: boolean): void {
  originMoveInProgress = inProgress
}

/**
 * Mirror the little the native background sync worker needs but can't read from
 * the WebView: the API origin (for the authenticated fetch) and the chosen sound
 * URIs (which live in this WebView's localStorage). The worker fills the tone of
 * each server-emitted alarm the *reminder* doesn't name one for. Also flushes the
 * WebView cookie jar so the worker can present the session cookie while the app is
 * closed.
 *
 * Exported so Settings can push a newly-picked device tone straight away. Without
 * that the change only reached native on the next resync (a WS event, resume, or the
 * ~15-minute worker), so a tone chosen and immediately tested rang as the old one.
 */
export async function mirrorSyncConfig(): Promise<void> {
  if (!isNative()) return
  // While the host moves this install to the public address, the page is still on the
  // original one, and mirroring its origin would undo the move before the restart.
  if (originMoveInProgress) return
  await AlarmPlugin.setSyncConfig({
    apiBaseUrl: window.location.origin,
    alarmSoundUri: chosenSoundUri('alarmSound'),
    notificationSoundUri: chosenSoundUri('notificationSound'),
    nagSoundUri: chosenSoundUri('nagSound'),
    accountId: signedInAccountId ?? '',
  }).catch(() => {})
}

/** POST any acks the user confirmed natively while the WebView wasn't running. */
async function drainPendingAcks(): Promise<void> {
  const { occurrenceIds } = await AlarmPlugin.drainPendingAcks()
  // A Done on the escalation alarm acks the underlying occurrence.
  const baseIds = new Set(
    occurrenceIds.map((id) =>
      id.endsWith(ESC_SUFFIX) ? id.slice(0, -ESC_SUFFIX.length) : id,
    ),
  )
  for (const id of baseIds) {
    await apiFetch(`/api/occurrences/${id}/ack`, { method: 'POST' }).catch(
      () => {},
    )
  }
}

/** POST snoozes the user made from the native notification to the server. */
async function drainPendingSnoozes(): Promise<void> {
  const { snoozes } = await AlarmPlugin.drainPendingSnoozes()
  for (const { occurrenceId, minutes } of snoozes) {
    const id = occurrenceId.endsWith(ESC_SUFFIX)
      ? occurrenceId.slice(0, -ESC_SUFFIX.length)
      : occurrenceId
    await apiFetch(`/api/occurrences/${id}/snooze`, {
      method: 'POST',
      body: JSON.stringify({ minutes }),
    }).catch(() => {})
  }
}

/** POST silences the user made from the native alarm to the server. */
async function drainPendingSilences(): Promise<void> {
  const { occurrenceIds } = await AlarmPlugin.drainPendingSilences()
  // A Silence on the escalation alarm silences the underlying occurrence.
  const baseIds = new Set(
    occurrenceIds.map((id) =>
      id.endsWith(ESC_SUFFIX) ? id.slice(0, -ESC_SUFFIX.length) : id,
    ),
  )
  for (const id of baseIds) {
    await apiFetch(`/api/occurrences/${id}/silence`, { method: 'POST' }).catch(
      () => {},
    )
  }
}

/** Pull the server's occurrence set and replace the device's local alarms. */
export async function syncAlarms(): Promise<void> {
  // Signed out (or not signed in yet): a sync would mirror whatever cookie the WebView still
  // holds, which during sign-out is the session being ended.
  if (!isNative() || !signedInAccountId) return
  await drainPendingAcks().catch(() => {})
  await drainPendingSnoozes().catch(() => {})
  await drainPendingSilences().catch(() => {})
  await mirrorSyncConfig()
  const data = await apiFetch<SyncResponse>('/api/sync/occurrences')
  await AlarmPlugin.scheduleAll({ alarms: data.alarms.map(toScheduledAlarm) })
  // After the alarms, and tolerant of failure: the agenda only feeds a list (the
  // Android Auto screen), so a device that can't take it is stale in a screen rather
  // than short an alarm. `?? []` because the field post-dates the first releases —
  // a client can outlive the server it is talking to.
  await AlarmPlugin.setAgenda({ entries: data.agenda ?? [] }).catch(() => {})
}

/**
 * Pages a notification tap may open by path. Only Current, where a share request
 * is answered; anything else a host sends is ignored, so the bridge never becomes
 * a general deep link.
 */
const NOTIFICATION_PATHS = new Set(['/'])

/** Drain a notification tap into the reminder reading dialog route or an allowed page. */
async function consumePendingNavigation(): Promise<void> {
  const { reminderId, path } = await AlarmPlugin.consumePendingNavigation()
  if (reminderId) navigateApp(`/reminders/${reminderId}`)
  else if (path && NOTIFICATION_PATHS.has(path)) navigateApp(path)
}

// Coalesce bursts of WS events / resumes into a single re-sync.
let resyncTimer: ReturnType<typeof setTimeout> | null = null
function scheduleResync(): void {
  if (resyncTimer) return
  resyncTimer = setTimeout(() => {
    resyncTimer = null
    void syncAlarms().catch(() => {})
  }, 500)
}

/**
 * Register for FCM so the server can push fire/escalate/dismiss/sync to this
 * device (the cross-device / ad-hoc / closed-app backup to on-device alarms). The
 * native FcmService acts on pushes even when the bridge is dead; these JS listeners
 * cover token hand-off and the bridge-alive resync.
 *
 * Gated on the server's `fcmEnabled`: calling PushNotifications.register() without
 * Firebase configured hard-crashes the app (a native error JS can't catch), so we
 * only register when the server reports FCM is set up — which means the operator
 * has provisioned Firebase and the APK ships google-services.json.
 *
 * Android only: the same plugin on iOS returns an APNs token, which the server would
 * store as an FCM one and never reach.
 */
async function initFcm(): Promise<void> {
  if (nativePlatform() !== 'android') return
  let fcmEnabled: boolean
  try {
    fcmEnabled = (await apiFetch<PushConfig>('/api/push/config')).fcmEnabled
  } catch {
    return
  }
  if (!fcmEnabled) return

  await PushNotifications.addListener('registration', (token) => {
    registeredFcmToken = token.value
    void registerPushToken().catch(() => {})
  })
  await PushNotifications.addListener('registrationError', () => {
    /* leave on-device alarms as the guarantee; nothing to do */
  })
  // A push arriving while the bridge is alive: the FcmService already applied the
  // self-contained action natively, so just reconcile to the server's truth.
  await PushNotifications.addListener('pushNotificationReceived', () =>
    scheduleResync(),
  )
  await PushNotifications.register().catch(() => {})
}

let started = false

/**
 * The account this page is signed in to, mirrored to the host so it can ignore pushes
 * for any other account. Null while signed out.
 */
let signedInAccountId: string | null = null

/**
 * Forget the signed-in account, on sign-out or an account change. The host forgets its
 * copy in `cancelAll`, which the same cleanup calls (`clearNativeAlerts`).
 */
export function forgetNativeAccount(): void {
  signedInAccountId = null
  // A resync queued before sign-out must not run after it: the server's logout response
  // has not cleared the cookie yet, so it would mirror the ending session back.
  if (resyncTimer) {
    clearTimeout(resyncTimer)
    resyncTimer = null
  }
}

/**
 * Call whenever the user is signed in (no-op on web).
 *
 * The first call starts native sync. A later call, after a sign-out and a sign-in in
 * the same page, registers this device's push token again, because signing out
 * deleted its registration on the server, and re-arms the new account's alarms.
 *
 * @param accountId the signed-in account's id.
 */
export async function initNative(accountId: string): Promise<void> {
  if (!isNative()) return
  signedInAccountId = accountId
  if (started) {
    void registerPushToken().catch(() => {})
    scheduleResync()
    return
  }
  started = true
  // Alarm permissions are not requested here. Each one is explained first, one at
  // a time, by the permission guide and the alarm banner (native/permissions/), so
  // nothing in this await chain waits on the user reading a dialog.
  // Sync the device-default prominence so the native INHERIT fallback matches the
  // local setting even if it was changed while the app was closed (no-op natively
  // if unchanged, so this won't needlessly re-post).
  await AlarmPlugin.setDefaultShadeProminence({
    minimized: defaultShadeMinimized(),
  }).catch(() => {})
  // Live updates: react to the server's WS stream. Subscribed before the first sync, which
  // can take seconds to arm: a change made meanwhile would otherwise be missed until the
  // next resume.
  subscribeWs((event) => {
    if (event.type === 'dismiss') {
      // Ack/snooze (from any device or the in-app Done button) clears the alarm:
      // stop the on-device sound/notification for that occurrence immediately,
      // including its escalation alarm.
      void AlarmPlugin.cancel({ occurrenceId: event.occurrenceId }).catch(
        () => {},
      )
      void AlarmPlugin.cancel({
        occurrenceId: event.occurrenceId + ESC_SUFFIX,
      }).catch(() => {})
      scheduleResync()
    } else if (event.type === 'silence') {
      // Silenced on another device: stop this device's ringing alarm but keep the
      // notification nagging (down to a soft notification). The resync then sees
      // the occurrence is no longer escalated and won't re-arm its alarm.
      void AlarmPlugin.silence({ occurrenceId: event.occurrenceId }).catch(
        () => {},
      )
      void AlarmPlugin.silence({
        occurrenceId: event.occurrenceId + ESC_SUFFIX,
      }).catch(() => {})
      scheduleResync()
    } else if (
      event.type === 'reminder.changed' ||
      event.type === 'share.changed' ||
      event.type === 'occurrence.changed' ||
      event.type === 'occurrence.fired'
    ) {
      scheduleResync()
    }
  })
  await syncAlarms().catch(() => {})
  // Autonomous background re-sync: the device keeps its own alarm schedule fresh
  // from the server on a ~15-min cadence (and when connectivity returns) WITHOUT
  // the WebView or a server push. This is what makes on-device alarms the trigger
  // and server push mere insurance — a total push outage only staggers freshness,
  // it never stops alarms from firing. Idempotent (KEEP), so this just ensures it.
  await AlarmPlugin.ensureBackgroundSync().catch(() => {})
  await initFcm().catch(() => {})
  await consumePendingNavigation().catch(() => {})

  // The reliable deep-link path: native pushes this the moment a tap parks a
  // target, whether or not the activity ever paused.
  void AlarmPlugin.addListener('pendingNavigation', () => {
    void consumePendingNavigation().catch(() => {})
  })
  // Kept as a backstop for the cold-ish cases (process restored, plugin not yet
  // loaded when the intent landed) — draining twice is harmless, it's consume-once.
  void App.addListener('resume', () => {
    void consumePendingNavigation().catch(() => {})
    scheduleResync()
  })
}

// Tokens remain in memory; native/FCM remains the credential owner across restarts.
let registeredFcmToken: string | null = null

/**
 * Register this device's push token with the signed-in session, in the current
 * language. Called when the token arrives, after a sign-in in the same page, and when
 * the user changes language. A no-op until the token is known.
 */
export async function registerPushToken(): Promise<void> {
  if (!registeredFcmToken) return
  await apiFetch('/api/push/subscriptions', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'FCM',
      token: registeredFcmToken,
      locale: getLocale(),
    }),
  })
}
