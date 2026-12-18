import {
  applyNativeLocale,
  initializeNativeText,
  nativeLocale,
  nativeText,
  onNativeLocaleChanged,
} from './localization.js'
/**
 * Resident tray host for Linux and macOS. Native delivery consumes shared server
 * projections; the hosted app owns management. Everything that differs by
 * operating system comes from `platform/`, so this file never branches on it.
 */
import {
  app,
  dialog,
  ipcMain,
  Menu,
  net,
  powerMonitor,
  session,
  shell,
} from 'electron'
import { createHostLog } from './host-log.js'
import { join, resolve } from 'node:path'
import { ProfileSession } from './profile-session.js'
import { BackgroundClient } from './background-client.js'
import { NotificationEngine } from './notification-engine.js'
import { SettingsStore } from './settings.js'
import { HostedWindow } from './hosted-window.js'
import { BrowserSignInFlow } from './browser-sign-in.js'
import {
  LEGACY_SERVER,
  copySessionCookie,
  hasSession,
  moveTarget,
  moveUrl,
  startupServer,
  validCarry,
} from './session-move.js'
import { activationAnchor } from './window-placement.js'
import { RecoveryWindows } from './recovery-window.js'
import { ResidentTray } from './resident-tray.js'
import { ringingLabel } from './notification-content.js'
import { HostSettings } from './host-settings.js'
import { UpdateController } from './update-controller.js'
import { downloadUpdate } from './update-download.js'
import { createHostPlatform, type HostPlatform } from './platform/index.js'

const root = resolve(__dirname, '..')
// The platform logs through this forwarder because the log needs the profile path it chooses.
const platform = createHostPlatform(root, (message, error) =>
  log(message, error),
)
app.setName('Persistent')
if (platform) {
  app.setPath('userData', join(app.getPath('appData'), platform.profileFolder))
  platform.prepareApp()
}
// Let Electron select the native backend. Explicit --ozone-platform remains
// available for desktops that need X11/XWayland positioning compatibility.
const logDirectory = join(app.getPath('userData'), 'logs')
// Launcher-owned output pipes can close while the resident process is still alive.
const log = createHostLog(logDirectory)

let hosted: HostedWindow | null = null
let shutdown: (() => Promise<void>) | null = null
let quitting = false
if (!platform) {
  console.error(
    'This application is the Linux and macOS host. Use apps/desktop for Windows.',
  )
  app.exit(1)
} else if (!app.requestSingleInstanceLock()) {
  platform.anotherInstanceRunning()
  app.exit(0)
} else {
  const host = platform
  process.on('SIGTERM', () => app.quit())
  process.on('SIGINT', () => app.quit())
  app.on('second-instance', () => hosted?.show())
  app.on('window-all-closed', () => {
    /* Closing management windows keeps the tray process resident. */
  })
  app.on('before-quit', (event) => {
    if (quitting) return
    event.preventDefault()
    quitting = true
    void shutdown?.().finally(() => app.quit())
    if (!shutdown) app.quit()
  })
  void app
    .whenReady()
    .then(() => start(host))
    .catch((error: unknown) => {
      log(host.text.startFailedLog, error)
      dialog.showErrorBox(
        nativeText('Persistent could not start'),
        host.text.startFailed(),
      )
      quitting = true
      app.quit()
    })
}

/** Wire authenticated profile access, windows, native notifications, settings and process cleanup. */
async function start(platform: HostPlatform): Promise<void> {
  if (await platform.handleLaunch()) return
  const store = new SettingsStore(app.getPath('userData'), log)
  initializeNativeText(store.current.locale, app.getPreferredSystemLanguages())
  const profile = session.fromPartition('persist:persistent')
  // An install that never saved a server predates the public address; keep it where its
  // session is instead of opening the new address signed out (session-move.ts).
  if (!store.savedServer) {
    let legacySession = false
    try {
      legacySession = await hasSession(profile.cookies, LEGACY_SERVER)
    } catch (error) {
      log('Original-address session check failed', error)
    }
    const server = startupServer(false, store.current.server, legacySession)
    if (server !== store.current.server)
      store.save({ ...store.current, server })
  }
  const authentication = new ProfileSession(
    profile.cookies,
    () => store.current.server,
    log,
  )
  // The PWA deliberately has no notification channel. No remote page receives OS permissions through this host.
  profile.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  )
  profile.setPermissionCheckHandler(() => false)
  hosted = new HostedWindow(
    profile,
    store,
    root,
    platform.compositorPlaced,
    platform.hidesPreviousWindowLast,
    log,
    () => settings.send(),
    (action) => {
      if (action === 'pin')
        void settings.apply({ pinFlyout: !store.current.pinFlyout })
      else recovery.open()
    },
    (window) => platform.hideFromTaskbar(window),
    (title, bounds) => {
      const current = store.current
      platform.placeFlyout?.({
        title,
        placement: current.placement,
        anchor: bounds ? activationAnchor(bounds) : undefined,
        saved:
          current.x !== undefined && current.y !== undefined
            ? { x: current.x, y: current.y }
            : undefined,
      })
    },
  )
  const window = hosted
  let clearingProfile = false
  const updates = platform.updates
  const canInstall = updates?.canInstall === true
  const publicFetch = (input: string, init?: RequestInit) =>
    net.fetch(input, init)
  const updater = new UpdateController({
    automatic: store.current.checkUpdatesAutomatically,
    find: async () => (updates ? updates.find(app.getVersion()) : null),
    confirm: async (action, version) => {
      if (!updates?.canInstall)
        throw new Error(
          updates?.cannotInstallMessage ?? 'Updates come from the app store.',
        )
      return recovery.confirmUpdate(action, version)
    },
    download: (update, signal, progress) =>
      downloadUpdate(
        update,
        join(app.getPath('userData'), 'updates'),
        publicFetch,
        signal,
        progress,
      ),
    install: async (file, update) => {
      if (!updates) throw new Error('Updates come from the app store.')
      await updates.install(file, update)
      if (!quitting) {
        app.relaunch({
          args: process.argv.slice(1),
          ...(updates.relaunchPath ? { execPath: updates.relaunchPath } : {}),
        })
        app.quit()
      }
    },
    changed: () => recovery.syncUpdate(),
    log,
  })
  const recovery = new RecoveryWindows({
    updater,
    platform: platform.id,
    updates: platform.updates !== null,
    compositorPlaced: platform.compositorPlaced,
    hideFromTaskbar: (window) => platform.hideFromTaskbar(window),
    trayAvailable: () => platform.trayAvailable(),
    root,
    version: app.getVersion(),
    logDirectory,
    store,
    openAppSettings: () => window.navigate('/settings'),
    log,
    changeServer: async (server) => {
      await clearSignIn()
      store.save({ ...store.current, server })
      await window.load()
    },
    clearSignIn: async () => {
      await clearSignIn()
      await window.load()
    },
  })
  const icon = platform.icon
  const notifications = platform.notifications
  // Filled once the menu exists; the engine names ringing reminders on it from then on.
  const trayHolder: { tray?: ResidentTray } = {}
  const engine = new NotificationEngine({
    show: (alarm, id, confirming, audible) =>
      notifications.show(alarm, id, confirming, audible),
    close: (id) => notifications.close(id),
    audio: (active) => recovery.setAudio(active),
    ringing: (titles) => {
      if (platform.namesRingingInTray)
        trayHolder.tray?.setTitle(ringingLabel(titles))
    },
    open: (reminderId, occurrenceId) =>
      window.openReminder(reminderId, occurrenceId),
    write: (id, action) => client.write(id, action),
    deliveryFailed: () => platform.text.deliveryFailed(),
    error: (message, kind) => {
      log(message)
      if (kind === 'action')
        void dialog.showMessageBox(window.window, {
          type: 'warning',
          title: nativeText('Check reminder action'),
          message,
        })
    },
  })
  const client = new BackgroundClient(
    {
      origin: () => store.current.server,
      cookie: () => authentication.cookieHeader(),
      request: (path, init) =>
        profile.fetch(new URL(path, store.current.server).href, {
          ...init,
          headers: { ...init.headers, 'X-Persistent-Locale': nativeLocale() },
          credentials: 'include',
          redirect: 'error',
          cache: 'no-store',
        }),
      log,
    },
    engine,
  )
  notifications.onAction = (id, action) => engine.action(id, action)
  notifications.onClosed = (id, reason) => engine.closed(id, reason)
  notifications.onRestart = () => engine.daemonRestarted()
  // A system that refuses this app's notifications turns them off once, with the reason.
  notifications.onUnavailable = () => {
    void settings
      .apply({ notifications: false })
      .then(() =>
        dialog.showErrorBox(
          platform.text.notificationsUnavailableTitle(),
          platform.text.notificationsUnavailable(),
        ),
      )
      .catch((error: unknown) =>
        log('Could not turn notifications off after a refusal', error),
      )
  }

  /** Clear the complete private profile, including personal offline cache and pending writes. */
  async function clearSignIn(): Promise<void> {
    window.setSignedIn(false)
    clearingProfile = true
    client.sessionChanged(true)
    window.clearPending()
    await window.webContents.loadURL('about:blank')
    try {
      await profile.clearStorageData()
      await profile.clearCache()
      await profile.clearAuthCache()
    } finally {
      authentication.forget()
      clearingProfile = false
    }
  }

  /**
   * Move this install from the original address to the public one, keeping its session
   * (`moveOrigin`, docs/host-bridge-contract.md). Ignored unless the install is on exactly the
   * original address; nothing changes unless the copied session cookie reads back.
   *
   * The cookie-identity watcher does not fence this as an account change: the copy holds the
   * same secret, so its identity is unchanged once the watched origin follows the new server.
   */
  async function moveSession(carryValue: unknown): Promise<void> {
    const target = moveTarget(store.current.server)
    if (!target) return
    const carry = validCarry(carryValue)
    if (!(await copySessionCookie(profile.cookies))) {
      log(
        'Session move skipped: the session could not be copied to the public address',
      )
      return
    }
    store.save({ ...store.current, server: target })
    // Background delivery reads the server per call; reconnect so /ws follows it now.
    client.resume()
    log('Session moved to the public address')
    await window.load(moveUrl(carry))
  }

  /** Native registration failure corrects the toggle instead of leaving an enabled but inert surface. */
  async function enableNotifications(enabled: boolean): Promise<boolean> {
    if (!enabled) {
      client.stop()
      return false
    }
    try {
      await notifications.connect()
      client.start()
      return true
    } catch (error) {
      client.stop()
      log(platform.text.notificationsFailedLog, error)
      dialog.showErrorBox(
        platform.text.notificationsUnavailableTitle(),
        platform.text.notificationsUnavailable(),
      )
      return false
    }
  }
  const settings = new HostSettings(
    store,
    platform.id,
    platform.startup,
    window,
    enableNotifications,
    log,
    platform.browserSignIn,
  )

  const browserSignIn = new BrowserSignInFlow({
    server: () => store.current.server,
    openBrowser: (url) => shell.openExternal(url),
    showApp: () => window.show(),
    tellPage: (message) => window.send(message),
    log,
  })
  window.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) browserSignIn.cancel()
  })

  let bridgeQueue = Promise.resolve()
  ipcMain.on('persistent:host', (event, message: unknown) => {
    if (
      event.sender !== window.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      !window.trusted(event.senderFrame?.url ?? '')
    )
      return
    if (typeof message !== 'object' || message === null) return
    const raw = message as {
      type?: string
      settings?: unknown
      locale?: unknown
      mode?: string
      background?: string
    }
    if (raw.type === 'signedOut') {
      window.setSignedIn(false)
      client.sessionChanged(true)
      window.clearPending()
      return
    }
    if (raw.type === 'startBrowserSignIn') {
      // Not queued: it waits for the user, and settings must keep working meanwhile.
      if (platform.browserSignIn) void browserSignIn.start()
      return
    }
    if (raw.type === 'signedIn') {
      browserSignIn.cancel()
      window.setSignedIn(true)
      client.sessionConfirmed()
      return
    }
    // Serialize settings changes so slow native registration cannot overwrite a later toggle.
    bridgeQueue = bridgeQueue
      .then(async () => {
        switch (raw.type) {
          case 'pageReady':
            window.ready()
            settings.send()
            return
          case 'notificationActionsReady':
            window.ready(true)
            return
          case 'notificationActionsGone':
            window.actionsGone()
            return
          case 'getHostSettings':
            settings.send()
            return
          case 'setHostSettings':
            await settings.apply(raw.settings)
            return
          case 'openHostSettings':
            recovery.open()
            return
          case 'moveOrigin':
            await moveSession((message as { carry?: unknown }).carry)
            return
          case 'close':
            window.requestClose()
            return
          case 'locale': {
            const locale = applyNativeLocale(raw.locale)
            if (locale) store.save({ ...store.current, locale })
            return
          }
          case 'appearance':
            if (
              typeof raw.background === 'string' &&
              typeof raw.mode === 'string'
            )
              window.appearance(raw.mode, raw.background)
            return
          default:
            return
        }
      })
      .catch((error: unknown) => log('Hosted bridge request failed', error))
  })
  await authentication.watch((paused) => {
    if (!clearingProfile) {
      if (paused) window.setSignedIn(false)
      window.discardPending()
      client.sessionChanged(paused)
    }
  })
  powerMonitor.on('resume', () => {
    client.resume()
    window.send({ type: 'checkForUpdate' })
  })
  const buildMenu = () =>
    Menu.buildFromTemplate([
      {
        label: nativeText('Open Persistent'),
        click: () => window.show(trayHolder.tray?.getBounds()),
      },
      {
        label: nativeText('Open in browser'),
        click: () => {
          void shell
            .openExternal(store.current.server)
            .catch((error: unknown) => log('Browser could not open', error))
        },
      },
      { type: 'separator' },
      {
        label: nativeText('Reload'),
        click: () => {
          void window.load()
        },
      },
      { label: nativeText('Settings'), click: () => recovery.open() },
      { type: 'separator' },
      { label: platform.text.quit(), click: () => app.quit() },
    ])
  const resident = new ResidentTray(
    icon,
    platform.traySize,
    buildMenu(),
    (bounds) => window.toggle(bounds),
    log,
    platform.watchTray ? () => platform.trayAvailable() : undefined,
    platform.trayMenuOnSecondaryClick,
  )
  trayHolder.tray = resident
  onNativeLocaleChanged(() => {
    resident.setMenu(buildMenu())
    window.syncChrome()
    recovery.syncLocale()
    void engine.refreshPresentation()
    client.resume()
  })
  Menu.setApplicationMenu(platform.applicationMenu())
  shutdown = async () => {
    updater.stop()
    browserSignIn.cancel()
    client.stop()
    await engine.reset()
    notifications.dispose()
    authentication.dispose()
    resident.destroy()
    recovery.dispose()
    window.dispose()
    await platform.dispose()
  }
  if (store.current.notifications)
    store.save({
      ...store.current,
      notifications: await enableNotifications(true),
    })
  settings.send()
  if (canInstall) updater.start()
  // Delivery and updates must not wait for a slow or failed hosted document.
  void window.load()
  // Always retain a launcher-accessible window. The first run is visible even without a tray extension.
  // Explicit autostart may hide only after a nonempty tray geometry is available; Wayland often supplies none.
  if (!platform.launchedInBackground() || !(await platform.trayAvailable()))
    window.show(resident.getBounds())
  log(platform.text.readyLog())
}
