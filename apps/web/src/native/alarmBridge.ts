/**
 * Bridge to the native AlarmPlugin: Kotlin on Android, Swift on iOS. Both schedule
 * on-device alarms that fire offline. The iOS plugin leaves out the methods that mean
 * nothing there, which reject with `UNIMPLEMENTED` as on an older Android host.
 * On the web (non-native) these are no-ops; browsers do not notify. See
 * docs/alarm-architecture.md and docs/ios-architecture.md.
 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import type { AlarmGrant } from './permissions/alarmGrants.js'
import type {
  DeviceAgendaEntry,
  SoundChoice,
  NativeAppearance,
  NativeLocale,
  NativeLanguageState,
  Locale,
} from '@persistent/shared'

export interface ScheduledAlarm {
  /** Occurrence id: the alarm's stable key and what we ack against. */
  occurrenceId: string
  /** Epoch milliseconds when the alarm should fire. */
  fireAtMs: number
  title: string
  body: string
  bodyTemplate?: 'escalated'
  baseBody?: string
  /** Loop the alarm sound every N seconds until acknowledged; 0 = single sound. */
  soundIntervalSeconds: number
  /** ALARM: looping sound + full-screen until Done. Otherwise a sound-once notification. */
  alarm: boolean
  /** Stays put / re-appears if swiped (true for both persistence levels). */
  ongoing: boolean
  /** Chosen sound URI for the first fire; '' = system default for the type. */
  soundUri: string
  /**
   * The title `soundUri` was picked under, so the device can find the tone by name
   * when the URI means nothing to it; a reminder's own tone was picked on whichever
   * device the user set it from, and `content://media/…` ids don't travel. Empty for
   * a tone picked on this device, where the URI is authoritative.
   */
  soundTitle: string
  /**
   * Tone for the follow-up nags (each re-sound while unconfirmed). '' = reuse
   * `soundUri`, i.e. the nag sounds the same as the fire. Only meaningful when
   * `soundIntervalSeconds > 0`; an ALARM loops one continuous tone and has no
   * separate follow-up to re-tone.
   */
  nagSoundUri: string
  /** The title `nagSoundUri` was picked under; see `soundTitle`. */
  nagSoundTitle: string
  /** Parent reminder id, so tapping the notification opens its reading dialog. */
  reminderId: string
  /**
   * This alarm is an escalation that can be silenced; stop the alarm but keep the
   * reminder nagging. Shows a "Silence" action; false for inherent ALARM reminders
   * (no softer nag to fall back to).
   */
  canSilence: boolean
  /**
   * Where this reminder's notification sits in the shade (visual only):
   * INHERIT = use the device default, else NORMAL / MINIMIZED. Ignored for
   * escalations/alarms, which always stay prominent.
   */
  shadeProminence: 'INHERIT' | 'NORMAL' | 'MINIMIZED'
  /**
   * The reminder has no schedule, so the host stacks this firing with the other
   * unscheduled ones instead of showing it on its own (visual only).
   */
  unscheduled: boolean
  /**
   * When the reminder was last edited (epoch ms; 0 when the server did not say),
   * which orders it within its shade stack (visual only).
   */
  editedAtMs: number
  /**
   * Whether Done asks "Confirm done / Not yet" before it acknowledges, already
   * resolved by the server for this device's user (`deviceAlarmSchema.confirmDone`).
   */
  confirmDone: boolean
}

export interface AlarmPluginPlugin {
  /** Persist device language for alarms and background sync; unsupported in older wrappers. */
  setLocale(options: { locale: NativeLocale }): Promise<void>
  /** New hosts reconcile Android's per-app picker before the page publishes a stored choice. */
  getLocale(options: {
    fallbackLanguageOverride: Locale | null
  }): Promise<NativeLanguageState>
  addListener(
    eventName: 'localeChanged',
    listener: (state: NativeLanguageState) => void,
  ): Promise<{ remove: () => Promise<void> }>
  /** Persist the app palettes for full-screen alarms, snooze screens, and shade accents. */
  setAppearance(options: { appearance: NativeAppearance }): Promise<void>
  scheduleAll(options: { alarms: ScheduledAlarm[] }): Promise<void>
  /**
   * Hand over the readable agenda: the wider set the device may *list* (a week of
   * firings, plus notes) without arming any of it.
   *
   * Deliberately its own call rather than a second field on `scheduleAll`: that one
   * arms exact alarms, and nothing about a list should be able to reach that code
   * path. The native side stores the two apart for the same reason.
   */
  setAgenda(options: { entries: DeviceAgendaEntry[] }): Promise<void>
  cancel(options: { occurrenceId: string }): Promise<void>
  cancelAll(): Promise<void>
  /** Stop a ringing escalation alarm but leave its notification nagging (no ack). */
  silence(options: { occurrenceId: string }): Promise<void>
  requestBatteryExemption(): Promise<{ granted: boolean }>
  /** Open the system "display over other apps" screen (see `overlay` below). */
  requestOverlayPermission(): Promise<{ granted: boolean }>
  /**
   * Whether a fired alarm can actually be shown. `notifications` false
   * (POST_NOTIFICATIONS denied) means a ringing alarm would have no visible/
   * stoppable surface; `fullScreen`/`exactAlarms` degrade reliability only.
   *
   * `overlay` is "display over other apps". It sounds cosmetic and isn't: on
   * Android 15 it is what exempts us from the background-activity-launch rules, so
   * without it a ringing alarm cannot take over the screen **while the device is
   * unlocked** and collapses to a heads-up banner with Done/Snooze buried in the
   * shade. Locked/screen-off is unaffected (the full-screen intent handles it).
   * Always true below Android 15, where the launch isn't blocked.
   */
  alarmReadiness(): Promise<{
    notifications: boolean
    fullScreen: boolean
    exactAlarms: boolean
    overlay: boolean
    /**
     * Exempt from battery optimization. Absent from hosts built before it was
     * reported; read it through `permissions/alarmGrants.ts`, which treats a
     * missing flag as unknown rather than missing.
     */
    battery?: boolean
  }>
  /**
   * Open the system screen that changes one readiness grant. Resolves straight
   * away with whether a screen opened (false when already granted, or the device
   * has no such screen); the outcome arrives by re-reading readiness on resume.
   * Missing from older hosts, which reject with `UNIMPLEMENTED`.
   */
  openPermissionSettings(options: {
    grant: AlarmGrant
  }): Promise<{ opened: boolean }>
  /**
   * iOS only: show the system's question for one grant and resolve once it is
   * answered. iOS asks once ever, so a grant refused before resolves at once.
   */
  requestPermission(options: { grant: AlarmGrant }): Promise<void>
  /**
   * The shell's own third-party notices, bundled in the APK. Missing from older
   * hosts, which reject with `UNIMPLEMENTED`; a build without the asset rejects too.
   */
  readNotices(): Promise<{ text: string }>
  /**
   * Open one of the app's own pages in the system browser. The host refuses any
   * other origin. Missing from older hosts, which reject with `UNIMPLEMENTED`.
   */
  openInBrowser(options: { url: string }): Promise<void>
  /**
   * Move this install to the public address (docs/host-bridge-contract.md): the host copies
   * its session cookie there and restarts on it, loading `#<carry>` so device preferences
   * follow. It refuses unless the page is on the original address. Missing from older hosts,
   * which reject with `UNIMPLEMENTED` and stay where they are.
   */
  moveOrigin(options: { carry: string }): Promise<{ moved: boolean }>
  /**
   * Set the device default shade prominence (for reminders set to INHERIT) and
   * re-post any live notifications so the change applies immediately.
   */
  setDefaultShadeProminence(options: { minimized: boolean }): Promise<void>
  /**
   * Whether this device vibrates for reminder notifications and nags; alarms are
   * not covered. The host owns the value, so the page keeps no copy. Missing from
   * older hosts, which reject with `UNIMPLEMENTED` and always vibrate.
   */
  getReminderVibration(): Promise<{ enabled: boolean }>
  setReminderVibration(options: { enabled: boolean }): Promise<void>
  /** Ensure the full-screen alarm may show over the lock screen (Android 14+ gate);
   * opens the per-app setting if not yet granted. */
  ensureFullScreenIntent(): Promise<{ allowed: boolean }>

  /** Open the system ringtone picker; returns the chosen uri + title (or cancelled). */
  pickSound(options: {
    type: 'alarm' | 'notification'
    current?: string
  }): Promise<{
    uri?: string
    title?: string
    cancelled?: boolean
  }>
  drainPendingAcks(): Promise<{ occurrenceIds: string[] }>
  /** Snoozes made from the native notification, awaiting POST to the server. */
  drainPendingSnoozes(): Promise<{
    snoozes: { occurrenceId: string; minutes: number }[]
  }>
  /** Silences made from the native alarm, awaiting POST to the server. */
  drainPendingSilences(): Promise<{ occurrenceIds: string[] }>
  /**
   * What a tapped notification asked to open (cleared on read): a reminder id, or
   * a page path for a share request. Each is '' when absent; older hosts send no
   * `path`.
   */
  consumePendingNavigation(): Promise<{ reminderId: string; path?: string }>
  /**
   * Fired when a notification tap parks a reminder to open. The `resume` event
   * can't carry this: it doesn't fire when the activity was already foreground
   * (the shade doesn't pause it), which is exactly the tap that appeared to do
   * nothing. Cold starts are covered by the drain in `initNativeSync`.
   */
  addListener(
    eventName: 'pendingNavigation',
    listener: () => void,
  ): Promise<{ remove: () => Promise<void> }>
  /**
   * Mirror what the background sync worker needs but can't read from the WebView:
   * the API origin and the chosen sound URIs. Also flushes the WebView cookie jar
   * so the worker can authenticate while the app is closed.
   *
   * `accountId` is the signed-in account's id. The host ignores a push for any other
   * account; an empty value leaves the stored one unchanged. Older hosts ignore it.
   */
  setSyncConfig(options: {
    apiBaseUrl: string
    alarmSoundUri: string
    notificationSoundUri: string
    nagSoundUri: string
    accountId: string
  }): Promise<void>
  /**
   * Ensure the periodic background re-sync worker is enqueued (idempotent). It
   * re-pulls the server's alarms and re-arms on-device on a ~15-min cadence and on
   * connectivity, independent of the WebView and server push.
   */
  ensureBackgroundSync(): Promise<void>
}

export const AlarmPlugin = registerPlugin<AlarmPluginPlugin>('AlarmPlugin')

/**
 * Open the system ringtone picker and return the tone, or null when the user
 * cancelled or the picker isn't there (the web, an older native build).
 *
 * Normalized here so both callers (Settings picking a device tone and the editor
 * picking a reminder's) agree on what a non-answer means: nothing changes. An
 * empty uri is *not* one of those; it is the picker's own "Default" row, a real
 * choice meaning "the system tone for this kind".
 */
export async function pickSound(
  type: 'alarm' | 'notification',
  currentUri: string,
): Promise<SoundChoice | null> {
  try {
    const result = await AlarmPlugin.pickSound({ type, current: currentUri })
    if (result.cancelled) return null
    return { uri: result.uri ?? '', title: result.title || 'Default' }
  } catch {
    return null
  }
}

/**
 * Native passkey bridge to Android's Credential Manager (the WebView lacks
 * navigator.credentials). Takes WebAuthn options JSON, returns the credential
 * response JSON for the server to verify.
 */
export interface PasskeyNativePlugin {
  createPasskey(options: { options: string }): Promise<{ response: string }>
  getPasskey(options: { options: string }): Promise<{ response: string }>
}

export const PasskeyNative = registerPlugin<PasskeyNativePlugin>('Passkey')

/** Native Sign in with Google via Credential Manager; returns an ID token (JWT). */
export interface GoogleAuthNativePlugin {
  signIn(options: { serverClientId: string }): Promise<{ idToken: string }>
}

export const GoogleAuthNative =
  registerPlugin<GoogleAuthNativePlugin>('GoogleAuth')

/** Native Sign in with Apple, in the iOS app only (ios-plugin/AppleSignInPlugin.swift). */
export interface AppleSignInNativePlugin {
  /** Rejects with the code `CANCELLED` when the person closes Apple's sheet. */
  signIn(): Promise<{
    idToken: string
    code?: string
    givenName?: string
    familyName?: string
  }>
}

export const AppleSignInNative =
  registerPlugin<AppleSignInNativePlugin>('AppleSignIn')

/** Whether the page runs in one of the phone and tablet apps, Android or iOS. */
export function isNative(): boolean {
  return Capacitor.isNativePlatform()
}

export type NativePlatform = 'android' | 'ios'

/**
 * Which phone or tablet app this is, or null elsewhere. Use it, not `isNative()`,
 * for anything one system has and the other lacks: permissions, sounds, the shade,
 * stores and wording.
 */
export function nativePlatform(): NativePlatform | null {
  if (!isNative()) return null
  return Capacitor.getPlatform() === 'ios' ? 'ios' : 'android'
}

/**
 * Whether this host can run a passkey or Google sign-in. Both fail inside the iOS
 * app's web view, so they wait there for a native plugin; every other host has them.
 */
export function canUsePasskeys(): boolean {
  return nativePlatform() !== 'ios' || Capacitor.isPluginAvailable('Passkey')
}

export function canUseGoogleSignIn(): boolean {
  return nativePlatform() !== 'ios' || Capacitor.isPluginAvailable('GoogleAuth')
}

/**
 * Whether this build can install an APK itself.
 *
 * The Android app ships in two flavors that load this *same* hosted web bundle,
 * so the update UI can't be compiled out: it has to ask at runtime. Only the
 * `direct` (sideloaded) flavor registers the native `Update` plugin; the Play
 * flavor deliberately omits it, because Play forbids an app it distributes from
 * updating itself. Gate every updater surface on this.
 */
export function hasNativeUpdater(): boolean {
  return isNative() && Capacitor.isPluginAvailable('Update')
}
