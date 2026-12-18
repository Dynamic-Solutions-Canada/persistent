/**
 * The macOS side of the host: a menu-bar app with no Dock icon, notification
 * center delivery, and a login item registered through the system's service
 * management. It ships only through the Mac App Store, so the store owns updates
 * and there is no installer launch mode. The profile folder is relied on by
 * installed copies and never changes.
 */
import { app, Menu, Notification } from 'electron'
import { join } from 'node:path'
import { nativeText } from '../localization.js'
import { MacNotifications } from '../mac-notifications.js'
import type {
  HostLog,
  HostPlatform,
  StartupRegistration,
} from './host-platform.js'

/**
 * The login item as macOS records it. The user can turn it off in System Settings
 * > General > Login Items, so it is read back each time rather than remembered.
 */
export class MacLoginItem implements StartupRegistration {
  enabled(): boolean {
    const item = app.getLoginItemSettings({ type: 'mainAppService' })
    return item.status === 'enabled'
  }

  set(enabled: boolean): void {
    app.setLoginItemSettings({ openAtLogin: enabled, type: 'mainAppService' })
  }
}

/** Build the macOS platform. `root` is the app directory, for the bundled icon. */
export function createMacPlatform(root: string, log: HostLog): HostPlatform {
  const icon = app.isPackaged
    ? join(process.resourcesPath, 'icon.png')
    : join(root, 'resources/icon.png')

  return {
    id: 'macos',
    profileFolder: 'Persistent',
    // The host places its own windows; the tray reports real menu-bar bounds.
    compositorPlaced: false,
    hidesPreviousWindowLast: false,
    icon,
    // Points, not pixels: the menu bar is 24 points tall and Retina scales the image.
    traySize: 18,
    // A click opens the window; right-click or Control-click opens the menu.
    trayMenuOnSecondaryClick: true,
    namesRingingInTray: true,
    browserSignIn: false,
    watchTray: false,
    startup: new MacLoginItem(),
    notifications: new MacNotifications(
      log,
      (options) => new Notification(options),
      () => Notification.isSupported(),
    ),
    updates: null,
    text: {
      startFailedLog: 'macOS host startup failed',
      startFailed: () =>
        nativeText(
          'Persistent could not start on this Mac. Check the logs folder inside its Application Support folder.',
        ),
      readyLog: () => 'macOS host ready',
      quit: () => nativeText('Quit'),
      notificationsFailedLog: 'macOS notification registration failed',
      notificationsUnavailableTitle: () =>
        nativeText('macOS notifications unavailable'),
      notificationsUnavailable: () =>
        nativeText(
          'Persistent cannot show notifications. Allow notifications for Persistent in System Settings > Notifications, then turn them on again.',
        ),
      deliveryFailed: () =>
        nativeText(
          'macOS notification delivery failed. Check the app log and notification settings.',
        ),
    },

    prepareApp() {
      // A menu-bar app: no Dock icon or app switcher entry, even while a window is open.
      app.dock?.hide()
    },

    applicationMenu: () =>
      Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]),

    launchedInBackground: () =>
      app.getLoginItemSettings({ type: 'mainAppService' }).wasOpenedAtLogin,

    anotherInstanceRunning() {},

    handleLaunch: async () => false,

    // With no Dock icon, windows never appear in the Dock or app switcher.
    hideFromTaskbar() {},

    trayAvailable: async () => true,

    async dispose() {},
  }
}
