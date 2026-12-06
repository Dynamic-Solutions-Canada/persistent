# Architecture

How Persistent's server, web app and native hosts fit together. Each large subsystem has its own document, linked below; this file is the overview and the list of where the product keeps data.

## Parts

- **`apps/api`:** Express, Prisma, PostgreSQL and a per-user WebSocket, plus the scheduling and escalation engine that turns reminders into occurrences and delivers pushes and emails.
- **`apps/web`:** the Vite, React and Joy UI PWA. It is the only UI codebase; every native host shows it.
- **`apps/mobile`:** the Capacitor (Android) wrapper that loads the web UI and adds native plugins: a custom alarm plugin (foreground service, exact alarms, full-screen alarm, looping sound), a passkey and Credential Manager bridge, and Google sign-in. See `apps/mobile/README.md`.
- **`apps/desktop`:** the WinUI 3 (C#) Windows tray app. It hosts the deployed web UI in a WebView2 flyout and adds session-bound persistent notifications and alarm audio while the PC is awake and the process is running.
- **`apps/electron-desktop`:** the Electron Linux tray host, with the same model as the Windows app.
- **`integrations/home-assistant`:** the Home Assistant custom integration (Python), published to HACS as a generated repo. It signs in with OAuth and listens to a per-account event stream; see [Home Assistant integration](docs/home-assistant-integration.md).
- **`packages/shared`:** the Zod schemas and inferred types shared by the API, the web app and the hosts.

Production is one Docker image serving the API and the built web app on one origin, plus PostgreSQL; see [deployment](docs/deployment.md).

## The persistence model

Undismissable notifications and repeating alarm sound while the app is closed are native-OS capabilities, not web ones. So:

- The **web app** is the management surface and sends no notifications.
- The **Windows and Linux apps** alert persistently while their tray process runs and the computer is awake, but cannot guarantee delivery through sleep or shutdown.
- The **Android app** is where the real guarantee lives.

Reminders fire offline through device-scheduled local alarms synced from the server, which is the source of truth; server push (FCM) is the cross-device, escalation and ad-hoc backup. Details: [alarm architecture](docs/alarm-architecture.md) and the user-facing guarantee in [notification behaviour](docs/notification-behavior.md).

## Auth

Passwordless: a one-time email code, a passkey, or Sign in with Google (when `GOOGLE_WEB_CLIENT_ID` is configured). All resolve to the same account by email. See [auth architecture](docs/auth-architecture.md).

## Sync model

The server owns the truth; clients hold a mirror. Reads go over HTTP (TanStack Query, with the cache persisted for offline reads). Writes apply optimistically and queue while offline, replaying after the account is confirmed on reconnect. Full-editor saves compare the server version that was opened, and focused text edits compare the original field or item text; a conflict returns 409 rather than overwriting a newer edit, and the open editor keeps its draft. Independent checklist operations preserve one another. Live updates arrive over the per-user WebSocket. The native clients also pull occurrences to schedule on-device alarms and send acknowledgements and snoozes back. First opening and foregrounding wait for fresh data; a previously signed-in account can reopen its saved personal data offline for up to seven days, with a visible offline status. See the [data and event contract](docs/data-event-contract.md).

## Settings and the app catalog

Language, regional formatting and time format share the Language and region card. The Account card holds the account's address and time zone, sign-out and email language, and links to Shared with me and to Manage account (`/settings/account`), which holds passkeys, connected apps, the data download and permanent deletion; native hosts' `/settings#export` links forward there. Sounds appear only in the Android app, and the get-the-app banner is hidden on Settings, whose Apps card offers the same. About is the final card, with its links in one wrapping row.

"Our other apps" hides Persistent by its stable product ID and labels every other app by platform, including Windows apps whose HTTPS Store links open on Android. Its catalog refresh from the public apps-promo repository on GitHub is optional and sends no account credentials. Bundled content and the last valid catalog stay available offline, and a failed refresh never blocks startup or shows an account error. New remote icons are cached by the service worker; bundled icons are precached with the web build.

## Subsystem documents

| Document                                                                 | Covers                                                                            |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| [docs/alarm-architecture.md](docs/alarm-architecture.md)                 | Device scheduling, FCM backup, escalation, the Android alarm plugin               |
| [docs/notification-behavior.md](docs/notification-behavior.md)           | The done, silence and snooze guarantee every surface must keep                    |
| [docs/auth-architecture.md](docs/auth-architecture.md)                   | Sessions, passkeys, Google sign-in, data isolation, sharing and assignment grants |
| [docs/data-event-contract.md](docs/data-event-contract.md)               | HTTP and WebSocket data flow, offline queueing, conflicts                         |
| [docs/desktop-architecture.md](docs/desktop-architecture.md)             | The Windows tray host, its notifications, packaging and widget                    |
| [docs/linux-desktop-architecture.md](docs/linux-desktop-architecture.md) | The Linux tray host and its packaging                                             |
| [docs/home-assistant-integration.md](docs/home-assistant-integration.md) | OAuth, the integration API and event stream, and the Home Assistant integration   |
| [docs/localization.md](docs/localization.md)                             | Catalogs, locales and native resource packaging                                   |

## Where data lives

What each part writes, and what remains when it is removed. Backup, export and account deletion are in [deployment](docs/deployment.md#backup-export-and-deletion).

| Part                   | Writes                                                                                                                                                                                                                                                                                                                                                            | After removal                                                                                                                                                                                                                                                      |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Server                 | PostgreSQL in the `persistent-data` Docker volume (accounts, reminders, occurrences, shares and share requests, assignments, push registrations, sessions, passkeys, connected apps with hashed OAuth tokens); the FCM service-account key in the host's `.secrets/`; container logs                                                                              | Account deletion removes the account's rows; see deployment                                                                                                                                                                                                        |
| Web app                | The browser's `localStorage` (the persisted query cache, the offline account profile, per-device display settings) and the service worker cache, all for the app's origin                                                                                                                                                                                         | Signing out or deleting the account clears that account's cached data; clearing the site's data removes the rest                                                                                                                                                   |
| Web analytics          | Visit records in the self-hosted Umami at analytics.dynamic-solutions.ca, from web browsers only, when `UMAMI_SCRIPT_URL` and `UMAMI_WEBSITE_ID` are set: the page path with identifiers replaced by `:id`, the referring site, browser, operating system, screen size and country; no cookies, IP address or device identifier (`apps/web/src/lib/analytics.ts`) | Kept until deleted in Umami; not linked to an account, so account deletion does not reach them                                                                                                                                                                     |
| Android                | App-private storage (the WebView profile with the session, the native alarm store and settings). Android backup is off (`allowBackup="false"`), so nothing goes to a cloud backup                                                                                                                                                                                 | Uninstalling removes it all                                                                                                                                                                                                                                        |
| Windows (Store, MSIX)  | `%APPDATA%\Persistent`: `settings.json`, the `WebView2` profile (session cookie and offline cache) and log files. The startup entry is the package's startup task                                                                                                                                                                                                 | Packaged writes to AppData are redirected into the package's folder, which Windows deletes on uninstall. Unconfirmed: a real uninstall has not been checked, and a `Persistent` folder that already existed from a portable build is written in place and survives |
| Windows (portable ZIP) | The same `%APPDATA%\Persistent` folder, and with Start at sign-in a value under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`                                                                                                                                                                                                                              | Deleting the folder you unzipped removes only the app. The AppData folder and the Run value remain until removed by hand (turn off Start at sign-in first)                                                                                                         |
| Linux (AppImage)       | `~/.config/persistent-linux` (settings, the Chromium profile with the session, logs, downloaded updates). With `--install`: `~/.local/share/persistent-linux/` (the AppImage and its icon) and `~/.local/share/applications/ca.persistent.desktop.desktop`. With Start at sign-in: `~/.config/autostart/ca.persistent.desktop.desktop`                            | Deleting the AppImage removes only the app; the folders and desktop entries above remain until removed by hand. Paths follow `XDG_CONFIG_HOME` and `XDG_DATA_HOME` when they are set                                                                               |
| Home Assistant         | In the user's own Home Assistant: the config entry with its OAuth tokens (`.storage/core.config_entries`), and the recorder's history of the Persistent entities, including reminder titles, notes and checklists carried by the event entity. The sensors' list of nagging reminders is kept out of the recorder                                                 | Removing the integration deletes the config entry; recorder history stays until Home Assistant purges it (10 days by default). Disconnecting in Persistent's Settings revokes the tokens at once                                                                   |
