/**
 * The operating-system seam of the Electron tray host.
 *
 * Everything the host does differently on Linux and macOS lives behind this
 * interface: where its profile lives, how windows are kept off the taskbar and
 * placed, start-at-login registration, the notification service, tray discovery,
 * self-updates, and launch modes such as the AppImage installer. The rest of the
 * host (hosted window, background client, notification engine, settings) is shared
 * and must not branch on `process.platform`.
 */
import type { BrowserWindow, Menu } from 'electron'
import type { DesktopPlatform } from '@persistent/shared'
import type { PresentedAlarm } from '../projection.js'
import type { LinuxUpdate } from '../release-check.js'
import type { KwinPlacement } from '../kwin-placement.js'

/** Where the flyout should open, for systems where the host must ask the compositor. */
export type FlyoutPlacementRequest = Omit<KwinPlacement, 'pid'>

/** The systems this host ships on. Windows is the separate WinUI app. */
export type HostPlatformId = Extract<DesktopPlatform, 'linux' | 'macos'>

export type HostLog = (message: string, error?: unknown) => void

/** The OS start-at-login entry, read back each time so external changes show in Settings. */
export interface StartupRegistration {
  enabled(): boolean
  set(enabled: boolean): void
}

/**
 * The OS notification service. Identifiers are the host's own numbers, stable for
 * the life of a notification, so the engine never sees a platform handle.
 */
export interface NotificationService {
  /** Rejects when the service cannot deliver actionable notifications. */
  connect(): Promise<void>
  /** Publish or replace a notification and return its identifier. */
  show(
    alarm: PresentedAlarm,
    replaceId: number,
    confirming: boolean,
    audible: boolean,
  ): Promise<number>
  close(id: number): Promise<void>
  dispose(): void
  /**
   * The body (`default`) or a button (`notification-content.ts`) was pressed. A
   * service that must know when the engine has finished with it awaits the result.
   */
  onAction: (id: number, action: string) => void | Promise<void>
  /**
   * The notification went away. `reason` uses the freedesktop codes, which the
   * engine reads: 3 means the host closed it, anything else means it should return.
   */
  onClosed: (id: number, reason: number) => void
  /** The service restarted and every published notification was lost. */
  onRestart: () => void
  /**
   * The system refuses this app's notifications altogether (macOS when they are
   * turned off in System Settings). The host turns notifications off and says why,
   * rather than retrying a refused delivery every few seconds.
   */
  onUnavailable?: () => void
}

/** How this system lets the host find, install and restart into a newer build. */
export interface HostUpdates {
  /** False when the running build cannot replace itself (for example, not installed). */
  readonly canInstall: boolean
  /** Shown when an update is offered but this build cannot install it. */
  readonly cannotInstallMessage: string
  /** The executable to restart into after installing, when not the running one. */
  readonly relaunchPath?: string
  find(currentVersion: string): Promise<LinuxUpdate | null>
  /** Replace the installed build with the verified download, then restart. */
  install(file: string, update: LinuxUpdate): Promise<void>
}

/**
 * Startup and failure wording that names the system. Log lines are English; the
 * rest are functions so they translate in the language active when shown.
 */
export interface HostPlatformText {
  startFailedLog: string
  startFailed(): string
  readyLog(): string
  /** The tray menu's last item: the system's own word for leaving an app. */
  quit(): string
  notificationsFailedLog: string
  notificationsUnavailableTitle(): string
  notificationsUnavailable(): string
  /** Shown or logged when a notification could not be delivered. */
  deliveryFailed(): string
}

export interface HostPlatform {
  readonly id: HostPlatformId
  /** The per-user data folder under the OS application-data directory. Never renamed. */
  readonly profileFolder: string
  /**
   * The compositor, not the host, decides where windows open (Wayland). Flyout
   * placement controls are hidden and windows use the toolbar type.
   */
  readonly compositorPlaced: boolean
  /**
   * When the hosted view moves between the sign-in window and the flyout, hide the old
   * window only after the new one is shown. Linux needs it, or the page can stay blank
   * (view-move.ts); macOS keeps the order it was tested with.
   */
  readonly hidesPreviousWindowLast: boolean
  /** A physical (non-ASAR) PNG for the tray and notifications. */
  readonly icon: string
  /** The tray icon's edge in pixels: Linux trays scale it down, the macOS menu bar does not. */
  readonly traySize: number
  /**
   * The tray menu opens only on a secondary click. macOS shows an attached menu on
   * every click, which would cover the window the primary click opens.
   */
  readonly trayMenuOnSecondaryClick: boolean
  /**
   * Name the ringing reminder beside the tray icon (the macOS menu bar), so the
   * alarm a user hears can be told apart from the notifications stacked with it.
   */
  readonly namesRingingInTray: boolean
  /**
   * The host can sign in through the system browser, which needs a listener on this
   * computer. The Mac App Store sandbox does not grant one, so macOS signs in in the app.
   */
  readonly browserSignIn: boolean
  readonly startup: StartupRegistration
  readonly notifications: NotificationService
  /** Null where the store or package manager owns updates. */
  readonly updates: HostUpdates | null
  readonly text: HostPlatformText

  /** Settings applied before the app is ready (names, dock or desktop identity). */
  prepareApp(): void
  /**
   * The application menu, or null for none. macOS needs one for the system's
   * Edit and Quit shortcuts to reach the hosted page and windows.
   */
  applicationMenu(): Menu | null
  /** This launch came from the start-at-login entry, so the window may stay hidden. */
  launchedInBackground(): boolean
  /** Another copy already holds the single-instance lock; explain if this launch needs it. */
  anotherInstanceRunning(): void
  /**
   * Run a launch mode other than a normal start. Returns true when it handled the
   * launch and the process should not continue starting.
   */
  handleLaunch(): Promise<boolean>
  /** Keep a window off taskbars and pagers where the system needs to be asked. */
  hideFromTaskbar(window: BrowserWindow): void
  /** Position the flyout where the host cannot do it itself (KWin under Wayland). */
  placeFlyout?(request: FlyoutPlacementRequest): void
  /** Whether a tray or menu bar host is available right now. */
  trayAvailable(): Promise<boolean>
  /** Poll for a returning tray service, so the tray can re-register. */
  readonly watchTray: boolean
  dispose(): Promise<void>
}
