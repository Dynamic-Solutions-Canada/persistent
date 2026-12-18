/**
 * The Linux side of the host: freedesktop notifications and autostart, AppImage
 * installation and updates, StatusNotifier tray discovery, X11 taskbar hints and
 * KWin placement under Wayland. Behaviour here is the shipped Linux host's; the
 * identifiers below (profile folder, desktop name) are relied on by installed
 * copies and never change.
 */
import { app, dialog, net } from 'electron'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { nativeText } from '../localization.js'
import { KwinFlyoutPlacement } from '../kwin-placement.js'
import {
  LinuxNotifications,
  statusNotifierAvailable,
} from '../notifications.js'
import { findLinuxUpdate } from '../release-check.js'
import { Autostart } from '../settings.js'
import { installUpdate } from '../update-install.js'
import { attachTaskbarHints } from '../window-taskbar.js'
import { installImage } from '../../scripts/install.js'
import type { HostLog, HostPlatform } from './host-platform.js'

/** True when Chromium will use the native Wayland backend rather than X11. */
function usesWayland(): boolean {
  const ozone = app.commandLine.getSwitchValue('ozone-platform')
  return (
    ozone === 'wayland' ||
    (ozone !== 'x11' && Boolean(process.env.WAYLAND_DISPLAY))
  )
}

/** The per-user XDG directory, honouring the override when set. */
function xdgDirectory(variable: string, fallback: string): string {
  return process.env[variable] || join(homedir(), fallback)
}

/**
 * Build the Linux platform. `root` is the app directory (for bundled icons) and
 * `log` may be a forwarder to a log that is created after the profile path is set.
 */
export function createLinuxPlatform(root: string, log: HostLog): HostPlatform {
  // Detected on first use, inside start() once the app is ready, as before the seam.
  let detected: boolean | undefined
  const waylandSession = () => (detected ??= usesWayland())
  // The notification daemon cannot read Electron ASAR paths; give it a physical bundled icon.
  const icon = app.isPackaged
    ? join(process.resourcesPath, 'icon.png')
    : join(root, 'resources/icon.png')
  const appImage = process.env.APPIMAGE
  let kwin: KwinFlyoutPlacement | undefined

  /** KWin placement is only needed on KDE under Wayland, and only once the flyout opens. */
  function kwinPlacement(): KwinFlyoutPlacement | undefined {
    if (
      !waylandSession() ||
      !/kde/i.test(process.env.XDG_CURRENT_DESKTOP ?? '')
    )
      return undefined
    kwin ??= new KwinFlyoutPlacement(app.getPath('userData'), log)
    return kwin
  }

  return {
    id: 'linux',
    profileFolder: 'persistent-linux',
    get compositorPlaced() {
      return waylandSession()
    },
    hidesPreviousWindowLast: true,
    icon,
    traySize: 32,
    trayMenuOnSecondaryClick: false,
    namesRingingInTray: false,
    browserSignIn: true,
    watchTray: true,
    startup: new Autostart(
      xdgDirectory('XDG_CONFIG_HOME', '.config'),
      appImage || process.execPath,
      app.isPackaged ? [] : [app.getAppPath()],
    ),
    notifications: new LinuxNotifications(icon, log),
    updates: {
      canInstall: app.isPackaged && Boolean(appImage),
      cannotInstallMessage:
        'Install and run an AppImage to use in-app updates.',
      relaunchPath: appImage,
      find: (currentVersion) =>
        findLinuxUpdate(currentVersion, process.arch, (input, init) =>
          net.fetch(input, init),
        ),
      install: (file, update) =>
        installUpdate(file, update, process.arch, appImage),
    },
    text: {
      startFailedLog: 'Linux host startup failed',
      startFailed: () =>
        nativeText(
          'The Linux host could not initialize. Check its log folder under persistent-linux in your user configuration directory.',
        ),
      readyLog: () =>
        `Linux host ready (${waylandSession() ? 'Wayland' : 'X11'} window policy)`,
      quit: () => nativeText('Exit'),
      notificationsFailedLog: 'Linux notification registration failed',
      notificationsUnavailableTitle: () =>
        nativeText('Linux notifications unavailable'),
      notificationsUnavailable: () =>
        nativeText(
          'Persistent needs a working desktop notification service with action support. Notifications remain off. Check your desktop session and app log, then try again.',
        ),
      deliveryFailed: () =>
        nativeText(
          'Linux notification delivery failed. Check the app log and notification service.',
        ),
    },

    prepareApp() {
      app.setDesktopName('ca.persistent.desktop.desktop')
    },

    applicationMenu: () => null,

    // The autostart entry adds this flag (settings.ts `Autostart`).
    launchedInBackground: () => process.argv.includes('--background'),

    anotherInstanceRunning() {
      if (process.argv.includes('--install'))
        dialog.showErrorBox(
          nativeText('Persistent is running'),
          nativeText('Quit Persistent before running the AppImage installer.'),
        )
    },

    async handleLaunch() {
      if (!process.argv.includes('--install')) return false
      if (!app.isPackaged || !appImage)
        throw new Error(
          'Run the AppImage with --install to install it for this user.',
        )
      const destination = await installImage(
        appImage,
        xdgDirectory('XDG_DATA_HOME', '.local/share'),
        process.arch,
        join(process.resourcesPath, 'icon.png'),
      )
      app.relaunch({
        execPath: destination,
        args: process.argv
          .slice(1)
          .filter((argument) => argument !== '--install'),
      })
      app.quit()
      return true
    },

    hideFromTaskbar(window) {
      // Wayland has no client-side taskbar hint; the toolbar window type covers it.
      if (!waylandSession()) attachTaskbarHints(window, log)
    },

    placeFlyout(request) {
      kwinPlacement()?.place(request)
    },

    trayAvailable: statusNotifierAvailable,

    async dispose() {
      await kwin?.dispose()
    },
  }
}
