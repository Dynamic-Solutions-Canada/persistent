/** Desktop-owned machine preferences shared by the hosted settings UI and native hosts. */
export interface DesktopWindowSize {
  id: string
  label: string
  width: number
  height: number
}

/** Windows offers a bounded native picker; Linux uses the full web picker instead. */
export interface DesktopSnoozeChoice {
  minutes: number
  label: string
}

/**
 * The desktop host the page is running in. Windows is the WinUI 3 app; Linux and
 * macOS are the same Electron host (`apps/electron-desktop`) on different systems.
 */
export type DesktopPlatform = 'windows' | 'linux' | 'macos'

/** Hosts own persistence and echo actual state. Optional capabilities preserve older Windows builds. */
export interface DesktopHostSettings {
  platform?: DesktopPlatform
  /** Live OS clock preference, absent on hosts without native clock detection. */
  deviceTimeFormat?: '12h' | '24h'
  snoozeInApp?: boolean
  /**
   * The host opens `/settings#export` from a trusted link click in the system browser
   * (Linux and macOS, A2). Absent on older hosts, which keep that link in the app.
   */
  exportInBrowser?: boolean
  /**
   * The host can sign in through the system browser (`startBrowserSignIn`). Absent on older
   * hosts and on macOS, which keep every sign-in method in the app's own window.
   */
  browserSignIn?: boolean
  notifications: boolean
  snoozeMinutes: number
  snoozeChoices: DesktopSnoozeChoice[]
  pinFlyout: boolean
  startAtSignIn: boolean
  flyoutSize: string
  flyoutSizes: DesktopWindowSize[]
  flyoutPlacement?: 'tray' | 'last' | 'center'
}

/** Capability/option metadata is read-only; only machine preferences can be requested by the page. */
export type DesktopHostSettingsPatch = Partial<
  Omit<
    DesktopHostSettings,
    | 'platform'
    | 'deviceTimeFormat'
    | 'snoozeInApp'
    | 'exportInBrowser'
    | 'browserSignIn'
    | 'flyoutSizes'
    | 'snoozeChoices'
  >
>
