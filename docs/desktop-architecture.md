# Desktop architecture (Windows tray app)

The Linux host and its platform boundaries are documented in [`linux-desktop-architecture.md`](linux-desktop-architecture.md).

`apps/desktop` is a WinUI 3 tray app that shows the hosted Persistent PWA in a flyout near the notification area. Read this before changing it, and read [`alarm-architecture.md`](alarm-architecture.md) first for why the guarantees are split the way they are.

## Presentation language

The hosted page sends an additive validated locale payload. The host persists display preferences for native tray/settings, notifications and the separate widget process; older hosts ignore the new message. Widget rendering reloads persisted preference changes on the next snapshot rather than relying on a process-local event. Bundled catalog failures keep English fallback with safe diagnostics. Manifest shell/widget-picker strings use package-relative `ms-resource` bindings generated for nine locales from canonical catalogs during packaging. The root `resources.pri` uses the final package identity and consolidates the original host resource candidates, including embedded XAML, with the generated metadata. The standalone host PRI remains unchanged by packaging. The Python-only launcher prepares byte-verified inputs under the existing narrow desktop source snapshot; no broader source root or shared-helper change is required. Packaging verification and the immediate-toast replacement trade-off are documented in [localization](localization.md). Windows installation/runtime and its release remain separate from the web/Android release.

## What it is, and what it deliberately is not

**It lets you view and act on reminders, and can alert you while the PC is awake and the app is running.**

The flyout hosts the real web app, so everything the web client can do works here: sign in (including passkeys, see below), Done / Snooze / De-escalate, the editor, checklists, history. When notifications are enabled, the native host keeps soft reminders present, restores them after dismissal, repeats configured nags and loops Windows alarm audio for Alarm reminders and escalations. It catches up from the server after startup, reconnect and resume.

What it does **not** do is guarantee delivery while the process is exited or the machine remains asleep or shut down. It owns no exact scheduled alarms that can wake Windows. The Android app schedules alarms on the phone so they can sound even without an internet connection.

This is the honest description and the docs, the Connection page and the About page all say it. A Windows app that _looked_ like it would nag you, and then didn't because the machine was asleep, would be worse than no Windows app.

**Persistent Windows notifications are the native signal it offers**, off by default and per machine. They use Windows Default and Alarm scenarios, then a host monitor restores dismissed toasts and re-alerts configured soft nags. See [Notifications](#notifications) below. The tray icon remains a plain mark. The host process, not the suspended page, owns delivery and recovery.

## Why a WebView, not a native client

The obvious build (native XAML lists over the REST API) was rejected. Hosting the shipped PWA instead means:

- **No duplicated contract.** No hand-maintained C# mirrors of `@persistent/shared` to drift from the server.
- **No second implementation of the done/silence/snooze rules.** [`notification-behavior.md`](notification-behavior.md) requires every surface to converge on the same outcome; a surface that _is_ the web client cannot diverge from it.
- **Sign-in for free, including passkeys.** WebView2 is Chromium and exposes `navigator.credentials`, so Windows Hello works, unlike the Android WebView, which has none and forced a native `PasskeyPlugin` (see [`auth-architecture.md`](auth-architecture.md)).
- **The right time zone by construction.** The page reports `Intl.DateTimeFormat().resolvedOptions().timeZone`. A native client would have sent `TimeZoneInfo.Local.Id` (a Windows id like `"Eastern Standard Time"`), which would have silently broken **every** schedule the user owns: `expandSchedule` returns `[]` for an unparseable zone, so nothing would materialize, on any device. The server now refuses such a zone (`packages/shared/src/time-zone.ts`): sign-in drops it, and a settings change is rejected.

The cost is that the host is coupled to the web bundle's behavior, which is what the bridge below is for.

## Signed-out window and signed-in flyout

Before the hosted page confirms sign-in, `AppFlyout` uses a regular overlapped presenter with a system caption, taskbar/switcher entry and minimize/maximize. It has no custom flyout strip or resize grips while signed out. A standard Settings button opens the native Connection/About window, including when the server cannot load. It stays open when focus moves away. It opens centred at its own size (800 by 760 DIP, `SignInWindowPlacement`), never the flyout's, and then belongs to the user: the tray, the Start menu and a second launch only restore and focus it, and it is placed again only when the display it was on is gone. Each change of presentation places the window afresh, so neither inherits the other's bounds. The sign-in page itself hands over to the system browser ([auth architecture](auth-architecture.md#desktop-apps-signing-in-through-the-browser)); when the browser returns, the app comes forward and the flyout skips its first light-dismiss check, so the user sees the result even if Windows kept the browser in front. The additive `signedIn` page message switches the same window and warm WebView2 to the existing borderless, always-on-top, light-dismiss flyout. `signedOut`, local profile clearing and a page that cannot load restore regular window mode. A reload keeps the flyout while the page confirms its session again, and falls back to the regular window after fifteen seconds without an answer. The saved pin applies only after sign-in. Switching presenters schedules the existing foreground check once after settling, covering a focus loss that happened before Windows could emit a new deactivation event. Close hides either presentation; only Exit ends the resident process.

The hosted bridge sends session confirmation to Windows as well as Linux after online server verification and prior-account cleanup. Older hosts ignore the message. Ship that hosted bridge before the new Windows host; an older page that never confirms sign-in leaves the new host safely in regular window mode.

## Process model

One resident process. `App.OnLaunched` takes a named-mutex single-instance lock (a second launch posts a "show the flyout" message to the first and exits; with `--silent`, which Windows passes when it reopens the app after an update, it only exits), then creates an **invisible tool window** (`MainWindow`) that owns the tray icon via `Shell_NotifyIcon` and lives for the session.

`MainWindow` also builds `AppFlyout` **at startup**, hidden. That is deliberate and load-bearing:

- The flyout is shown and hidden thereafter, never rebuilt. A cold WebView2 plus a page load is a visible pause on every tray click.
- Opening is instant and lands the user on the screen they left, rather than re-loading the app on every tray click.

**Hidden, the WebView is normally suspended.** `SetWebViewIdle` collapses the control and then calls `TrySuspendAsync` (order matters: it refuses while the controller is visible), freezing JavaScript and timers and letting the renderer's memory be reclaimed; `Resume` on show restores the page as it was. This is only affordable because no background feature needs the page continuously. While the tray icon carried a due-count badge the `/ws` socket had to stay live to feed it, so the most that could be done was stop rendering; removing the badge is what made real suspension possible. The socket drops while suspended and the web client reconnects on resume: the same path it already handles after a laptop sleeps.

**An open stays cloaked until the waking page has drawn.** A suspended WebView keeps the last image it presented, the list as it was when the flyout closed, and Windows draws that image before anything else in the window, including the native title bar. Without a gate every open flashed that old list, then the page's loading screen, then the fresh list (60 fps capture, 2026-12-03). So when `ShowNearTray` opens a WebView that slept, `CloakUntilPainted` cloaks the window with DWM (`DWMWA_CLOAK`) before showing it. A cloaked window still counts as shown, so the page wakes and draws; it posts `foregroundPainted` two animation frames after it becomes visible, and the window is uncloaked then. The first open after launch has no stale image and is not cloaked. A page that never posts it (an older build, or a browser process that has just exited) is revealed after 300 ms. The light-dismiss settle window (`_shownAtTicks`) restarts at the reveal, since that is when the user first sees the flyout.

The one thing suspension breaks is **staying current**. The page's service worker is `autoUpdate`, but the browser only looks for a new one on a navigation and on a ~24h timer, and this WebView navigates once, at startup, then spends its life frozen, so both triggers are gone. A tray app left running for a fortnight would still serve the bundle it started with. So `SetWebViewIdle(false)` posts `checkForUpdate` to the page on every resume (`lib/appUpdate.ts` acts on it, and also listens for `visibilitychange`, which collapsing the controller is supposed to drive: the message exists because that link cannot be verified outside Windows). Worker activation and these checks compare the loaded page's build identity with an uncached `build-id.json` probe. They refresh only for a confirmed mismatch, so a fresh page is not reloaded again when its worker catches up. The identity includes HTML and public assets as well as bundled code. Online navigations use network HTML; offline navigations fall back to the worker's precached shell.

The open that wakes the page is often a notification click, so after a web deploy the update reload lands just after the reminder has opened. The page puts that reminder's URL back before it reloads itself, and the new build opens it again (`apps/web/src/lib/linkedReminder.ts`). Every host that loads the hosted page shares this.

The shared web startup gate also handles the host's `checkForUpdate` message. On reopening, it hides cached page content behind a spinner until the session and active queries refresh, while preserving mounted dialogs and drafts. Offline, a previously confirmed account can show saved personal data with an offline status; queued writes stay paused until account confirmation on reconnect. See `docs/data-event-contract.md` for the seven-day local access policy.

Tray -> **Reload** remains the manual lever, since it is a real navigation.

The Windows widget is the one bounded exception. When its card becomes visible, the provider posts `Persistent_RefreshWidget` to the resident host. The host wakes the hidden WebView without showing the flyout, asks the page to refetch its two Upcoming inputs, stores the returned display-only snapshot, and suspends the WebView again. A 15-second timeout restores suspension if the page cannot answer. The provider watches the atomically replaced snapshot file and updates every pinned instance. This gives the card fresh data without keeping a second socket open or teaching C# how reminders work.

**Clicking the tray icon while the flyout is open closes it.** That needs a guard: the click itself deactivates the flyout, so light dismiss has already hidden it by the time the click message arrives, and a naive toggle would reopen the window the user was dismissing. `Toggle` ignores a click landing within `ReopenSuppressionMs` of a dismiss; `Show` (tray menu, second launch) is explicit and never suppressed.

## The bridge (`apps/web/src/native/desktopBridge.ts`)

Three hosts now load **one** hosted bundle: browser, Capacitor/Android, and this WebView2. None can be compiled in, so every difference is runtime feature detection: the same rule that already governs `hasNativeUpdater()`.

- `isDesktopHost()` tests for `window.persistentDesktop` (Linux) or `window.chrome.webview` (Windows); see [host bridge contract](host-bridge-contract.md). **Keep it distinct from `isNative()`**: Capacitor is absent here, so `isNative()` is false in the desktop host, and code that conflates the two silently misbehaves on one of them.
- `onHostMessage()` receives host→page messages: `back`, from the flyout's title-bar button, and `navigate` (below). The host does **not** call `CoreWebView2.GoBack()`: browser history is the trail of every hop the user made, which is the model the app deliberately rejected on Android. `performBack` (`useNativeBack.ts`) walks the screen hierarchy instead, shared with the Android gesture so the two cannot answer Back differently. Only the "ran out" case differs: Android leaves the app, the flyout closes via `requestClose()`.
- Browser notifications are unsupported on every web surface. The desktop host owns its Windows notification setting and delivery path; the hosted page never requests notification permission or subscribes to Web Push.
- `navigate` (host -> page) carries an in-app path from a toast click. The host does not navigate the WebView itself, for the same reason it doesn't call `GoBack()`: reloading would throw away the user's place. The page validates the path is root-relative before acting on it: a host message is not a privileged caller either.
- `checkForUpdate` (host -> page) says the flyout was just resumed, so the page should look for a new build (`lib/appUpdate.ts`).
- `refreshWidgetSnapshot` (host -> page) requests a refetch, and `widgetSnapshot` (page -> host) returns at most four preformatted Upcoming rows. The page applies the same selector used by `UpcomingPage`; C# only validates, stores and renders those strings. Signing out replaces the file with a signed-out empty snapshot.
- `getHostSettings` / `setHostSettings` / `openHostSettings` (page -> host) and `hostSettings` (host -> page) are the tray app's own settings, shown on the page's Settings screen. See [Settings](#settings) below.
- `pageReady` (page -> host) says the page's host-message listener is attached. **`_webViewReady` is not that moment** (it is set as soon as the control is built, before the page has navigated, let alone mounted) so a `navigate` posted then is simply lost. The host holds the latest requested path and flushes it on `pageReady`, which is what makes a toast click during startup, and the settings window's "Open Persistent settings", land where they say they will.
- **Handle host messages with an explicit switch and a `default: return`.** Adding `checkForUpdate` to a handler that fell through to "treat it as Back" is what made the flyout close itself on every open; see the light-dismiss section.
- The adaptive app promo **banner** shows only Android here, because advertising the Windows app inside itself is pointless. Its title-bar **button** is hidden, because the flyout is a ~420px column and a permanent fixture costs real space. Settings > Apps links both stores for reference.

Host-side, `AppFlyout.OnWebMessageReceived` ignores any message whose source is not the app origin. Web content is not a privileged caller.

## Settings

**There is one Settings screen, and it is the page's.** Windows notifications and their default snooze, start-at-sign-in, flyout size and placement, and the pin are all shown by `apps/web/src/native/desktop-settings/` on Settings > This device, beside the theme and time format the user already goes to Settings for. They remain **host** settings in every other respect: the host owns `settings.json`, applies them, and is the only writer. The page renders what it is handed and posts back what the user changed.

The split is by which surface a setting describes, not by who stores it:

| Setting                                          | Where                      | Why                                                                                     |
| ------------------------------------------------ | -------------------------- | --------------------------------------------------------------------------------------- |
| Windows notifications, snooze default            | Page                       | It is a notification setting, and the user is already on the notification screen        |
| Start at sign-in, flyout size and placement, pin | Page                       | They describe what the app does for the user                                            |
| Server address, "Clear saved sign-in"            | Native (`ConnectionPage`)  | A control for the setting that decides whether the page loads is no use inside the page |
| Version, update check, log folder                | Native (`AboutPage`)       | Both are needed precisely when the page is not working                                  |
| Settings window theme                            | Native (`AppSettingsPage`) | It themes that separate window; the flyout follows the page                             |

Time format lives in the page's Language and region card. Supporting hosts add read-only `deviceTimeFormat` (`12h` or `24h`) to `hostSettings`, reading `DateTimeFormatter.ShortTime.Clock` on every send so Match device follows Windows' chosen clock independently of the app's regional format. The settings provider subscribes before requesting and refreshes on the existing resume message. An explicit saved clock choice wins. Older hosts keep the regional-locale fallback; deploying the hosted page alone does not update their native clock detection. See [localization](localization.md) for the cross-platform contract.

Consequences worth knowing before changing this:

- **A patch is validated, never trusted** (`HostSettings.ApplyAsync`). The page is our own origin but still web content, and an unknown or out-of-range value is dropped rather than stored.
- **The host echoes the settings it holds after every write**, including after a failure, and the page treats that reply as authoritative over its own optimistic update. This is not ceremony: `RequestEnableAsync` can refuse a startup enable outright when the user has disabled the app in Task Manager, and without the echo the toggle would sit there claiming something Windows is not doing. **Start at sign-in is not stored at all**: it is asked of Windows on every send, because the user can change it from Task Manager and a stored copy would be a second answer that disagrees. (There was one, unread and unable to round-trip: `WhenWritingDefault` dropped a `false` from the file, which then read back as the `true` initializer.) `notifications` holds the same promise from the other end: `NotificationService.Sync` turns the setting back off when toast registration fails, so the echo cannot report notifications that could never arrive.
- **The snooze picker's options come from the host**, not from the web's `SNOOZE_PRESETS`. Windows allows a toast combo box five items and throws on the sixth, killing the whole toast, so `ToastNotifier` carries a five-item subset and is the only thing that knows that limit. A settings picker offering the full seven let the user choose two the notification could never start on, and `NearestChoice` then silently corrected them, with the shipped default of 10 minutes being one of the two, so the setting read "10 min" while every toast opened on "5 min". Same argument as `flyoutSizes`: the host owns the list, the page renders it.
- **The page ships ahead of the host.** The bundle is hosted and updates itself, while the `.exe` may be an older portable build or a pending Store update. A host that does not answer `getHostSettings` simply never sends `hostSettings`, and the page renders no card at all. That silence _is_ the version check; don't replace it with a hardcoded version compare.
- **The pin has two controls** (title bar and Settings), so each pushes to the other. It is the only setting that does.
- **Changing the size resizes the open flyout** (`ApplyFlyoutSize`). The control now lives inside the window it resizes, so deferring to the next open would look like it did nothing.
- **The size can also be dragged**, and then matches no preset, so the picker reports `custom` carrying the real dimensions rather than naming a preset the window does not match. Both halves of that label matter: Joy renders an Option's `label` prop once a value is picked, so putting the dimensions only in the list left "Custom" alone on the closed control, which is precisely the entry that has no meaningful name without them.
- **There is no settings cog in the flyout title bar.** A cog next to the page's own Settings tab, opening a second and differently-styled settings screen, is what this arrangement exists to remove. The native window is reachable from the tray menu, from "More Windows app settings" on the page, and from a **Settings button on the flyout's error panel**: that last one is not optional. Removing the cog otherwise left the failed-to-load state with no route to the server address, which is the setting whose entire justification for staying native is that you need it when the page will not load.

## Navigation containment

The flyout is not a browser, so:

- `NavigationStarting` cancels any top-level navigation off the app origin and hands the URL to the default browser. Landing on GitHub or a privacy policy inside a tray flyout is not useful.
- `NewWindowRequested` does the same for popups **except `accounts.google.com`**. Sign in with Google opens a popup that posts the credential back to its opener, which is exactly why the server sets `Cross-Origin-Opener-Policy: same-origin-allow-popups` (`apps/api/src/app.ts`). Hand that popup to the default browser and the hand-back never happens, so Google sign-in fails silently. Leave it in-app.

## Light dismiss

`AppFlyout` implements dismissal itself rather than using `OverlappedPresenter.CreateForContextMenu()`, because it hosts a full web app with text entry and needs ordinary activation and keyboard focus.

The naive version (hide on any `Deactivated`) is wrong: focus moving _into_ the hosted WebView2 can surface as a top-level deactivation, which would close the flyout the instant the user clicked into the page. So the handler re-checks on the next dispatcher turn (by which point the foreground window has settled) and stays open when `GetAncestor(GetForegroundWindow(), GA_ROOT)` is still the flyout.

Two defensive measures sit alongside it, neither of which was the cause of the flyout-vanishing bug below: read that first if you are debugging this again.

- `TakeForeground()` retries `SetForegroundWindow` while briefly attached to the foreground thread's input queue (`AttachThreadInput`). Windows' foreground lock only lets the foreground process call it, and a tray click leaves the _shell_ foreground, so the plain call can return false (a `bool` the code used to ignore) and the window would open unfocused.
- `SettleMs` makes the flyout refuse to light-dismiss for the first half-second after opening, since showing, activating and taking the foreground is not atomic and a `Deactivated` can land mid-sequence.

The dismissal logs the foreground window and its root at `Debug`. A flyout that closes when it shouldn't leaves no other trace, and that line separates "the user clicked away" from "we never had focus at all".

### The flyout that closed itself (and why the pin didn't help)

Reported from a real machine: the flyout vanished the instant it opened, on every click, and **turning the pin on changed nothing**. That last detail is the whole diagnosis: the pin returns early from `OnActivated`, so if it doesn't help, the close is not light dismiss at all.

It was `requestClose()`, from the page. `useNativeBack`'s host-message handler ended in a bare fall-through:

```ts
if (message.type === 'navigate') { … return }
if (performBack(here, go) === 'exhausted') requestClose()
```

so _every_ message that wasn't `navigate` was treated as a Back press. Adding `checkForUpdate` (which the host posts on every resume) meant opening the flyout ran Back, Back from the root screen is "exhausted", and the page asked the host to close the window it had just opened.

The lesson is the shape, not the missing case: **host messages are handled by an explicit switch with a `default: return`.** A channel whose unknown-message behaviour is "close the window" will break again the next time one is added. Note also that the fix shipped in the _web_ bundle, so it reached every installed desktop version without a new build.

### Every close is logged, because they look identical from outside

"It closes immediately" has several causes that are indistinguishable to the user, and guessing between them cost two wrong fixes. `HideFlyout` now takes a reason and logs it, at **Info**, since `NLog.config` floors the file target there and a `Debug` line only ever reaches an attached debugger, which is no use on someone else's machine. `%AppData%\Persistent\logs.*.txt` now names the culprit: `light dismiss`, `tray click while open`, `page requested close`, or a deliberate button. Keep it that way; add a reason with any new caller.

**The host ignores a `close` that arrives within `SettleMs` of opening.** This is not paranoia: the stale-bundle case above wedged the app. The page asked to close on every open, so it was never up long enough to fetch the fixed bundle: the update mechanism (`checkForUpdate` on resume) was itself the trigger. A host that refuses an instant close breaks that loop no matter what the page is running, which matters because the page updates independently of the host and can always be older than it.

Known closes the **pin does not guard**, because it only short-circuits light dismiss:

- **A double-click on the tray icon.** Windows delivers LBUTTONUP, LBUTTONDBLCLK, LBUTTONUP, so the second "up" toggles closed the window the first one opened. `Toggle` now ignores a close within `SettleMs` of opening: the mirror of the `ReopenSuppressionMs` guard, which only covered hide-then-click.
- **`page requested close`**, above.

### Running the version you think you are

The portable build is a folder you unzip, so several copies can exist. A second launch takes the single-instance mutex, posts "show the flyout" to the **already running** instance and exits, so starting a newly downloaded copy while an old one is running silently keeps you on the old binary. The About page reports the version actually running; check it before concluding a desktop fix did nothing.

A **pin** toggle (flyout header, and on the page's Settings screen, each pushing to the other) suppresses dismissal entirely, because a flyout you are typing a reminder into should not vanish on a stray click. The header's **close button** ignores the pin: pinning means "don't vanish when I click elsewhere", not "refuse to shut".

**`SettleMs` defers the check, it does not skip it.** It used to return outright during the grace window, which left the flyout stuck open for good: click away inside the first half-second and the deactivation was dropped, and since the window was already deactivated no second one was ever coming, so nothing re-asked. The delay decides only _when_ to look; `CheckLightDismiss`'s foreground test is what answers, and it is just as correct late as early.

## The flyout is themed, opaque, and frameless

**Use `OverlappedPresenter.CreateForContextMenu()`, not `Create()`.** An overlapped window always keeps a frame: stripping the border and title bar and disabling resize shrinks it but never reaches zero. Measured on a 150%-scaled display it left **3 physical pixels of non-client area on every edge**, which the app cannot paint, so it read as a pale hairline around a dark window no matter what the content did. A context-menu presenter is popup-based and has no frame, which is what the sibling tray app uses for the same job.

**Do not set `IsResizable = true` on it either.** It is _accepted_ (no exception, and it reads back `true`), so this looks like a free way to get drag-to-resize. Measured on the same 150%-scaled display it brings the frame straight back: `non-client top=10 left=10 bottom=10` against `0/0/0` for a fixed presenter, and the client area drops from 690x1230 to 670x1210. That is worse than the 3px an overlapped presenter costs, and it shows as a grey band above the header, because the app is not allowed to paint there. **Drag-to-resize is done by hand instead** (`Controls/ResizeGrip.cs` plus the grip handlers in `AppFlyout.xaml.cs`): transparent strips on the two edges opposite the tray corner capture the pointer and drive `AppWindow.MoveAndResize`. Their alignment is updated whenever the flyout moves, so the corner nearest the notification-area icon stays fixed for a taskbar on any monitor edge. Screen coordinates come from `GetCursorPos`, not the pointer event, since the window moves out from under the cursor mid-drag and an element-relative position measures against a frame of reference that is itself moving.

That is also why **no `DWMWA_BORDER_COLOR` or `DWMWA_CAPTION_COLOR`** is set here (only `DWMWA_WINDOW_CORNER_PREFERENCE`, plus `DWMWA_USE_IMMERSIVE_DARK_MODE` so DWM's own shadow/antialiasing follows the page's resolved light/dark mode). Those attributes colour a frame; on a window that shouldn't have one they are at best inert, and setting `DWMWA_BORDER_COLOR` to `COLOR_NONE` was actively worse: it removed the fill and let the desktop show through the frame instead.

If a stray edge ever reappears, read the `flyout chrome:` line in `%AppData%\Persistent\startup.log` before touching colours. It reports the window rect against the client rect, and a non-zero `top`/`left`/`bottom` says the pixels are non-client, i.e. not a colour problem at all. Four rounds went into colour attributes before that measurement existed.

Two further things had produced a _band across the top_ specifically, and are worth keeping straight because fixing one did not fix the other:

- **`DesktopAcrylicBackdrop` follows the system theme.** The flyout has no backdrop; its root paints an opaque app background instead. `NativeAppearanceSync` sends a validated `appearance` message with the selected palette's concrete background and resolved light/dark mode. `FlyoutAppearance` applies it to the root, WebView loading background, and DWM dark-mode flag. Match system updates through the page's existing OS listener. Initial chrome follows the OS until the page loads. `ThemeManager` remains scoped to the separate settings window.
- **`ExtendsContentIntoTitleBar` + `SetTitleBar` on a window with no title bar.** Those are for a window that _has_ a caption and wants to draw into it. Setting them while the presenter is `SetBorderAndTitleBar(false, false)` left WinUI reserving a caption strip and painting it the system caption colour. Don't set them here. The client-area header handles dragging without adding a system frame.

## Tray placement

The default flyout size is 420 x 960 DIPs, giving reminder editors room comparable to the phone app. Saved custom dimensions remain unchanged. Placement clamps the window to the monitor work area, so the taller preference stays usable on smaller displays.

By default the flyout follows the notification-area icon, not a presumed taskbar edge. `Shell_NotifyIconGetRect` supplies the icon's physical screen rectangle; the flyout chooses the nearest corner of that monitor's work area and keeps a 12-DIP inset. This covers top, bottom, left, and right taskbars, including a secondary monitor whose taskbar is arranged differently from the primary one. The cursor is only a fallback while Explorer is rebuilding the notification area and cannot return the icon rectangle.

The physical size is computed from the scaling of the monitor the flyout is about to open on, never from the window itself. The flyout stays alive while hidden and keeps the DPI of the display it was last shown on until it has moved, so sizing from the window opened it at the previous display's scale (too large or too small) whenever it opened on a display with different scaling. A scaling change on the same display reaches the hidden window and was never affected. The Settings window saves its size in physical pixels together with the DPI it was saved at, and rescales it for the monitor it reopens on.

The nearest-corner rule also applies when a size setting changes while the flyout is open. It anchors from the window's own centre in that case, so changing a setting cannot make the window jump to whichever monitor currently holds the mouse.

The Settings page also offers the last dragged position and the center of the tray icon's monitor. Dragging the client-area header stores its final physical screen position; the next open uses that position only when "Where I left it" is selected. Saved coordinates are clamped to the current monitor work area, so a disconnected or rescaled display cannot strand the window off-screen. When Windows animations are enabled, the complete window slides a short distance into place. Moving the whole window keeps the WebView and native chrome in step.

## Windows Widgets Board

The installed MSIX registers `Persistent.Widget`, a small out-of-process C# widget provider. Windows starts it through COM only when the Widgets Board needs it. The card supports small, medium and large sizes and opens `Persistent.Desktop.exe`; the tray app's single-instance path then shows the existing warm flyout if it is already running.

The manifest's `TrustedPackageFamilyNames` entry for stable Edge is required even though the provider itself is native C#. The Widgets Board uses that package to host provider content; omitting the trust entry leaves the extension installed and visible in the package manifest but silently excludes it from the picker.

The widget is a **read-only Upcoming summary**, not a second reminder client. Windows widgets use Adaptive Cards and run outside the WebView2 profile, so they cannot reuse the PWA session or UI. The authenticated page applies the same `selectUpcomingReminders` helper as `UpcomingPage` for owned reminders, formats at most four rows, and posts those display strings to the host. The provider has no REST client, cookie, reminder DTO, schedule calculation, checklist state or reminder action. Selecting a row opens the real app.

The host validates and caps every string, then atomically replaces `%AppData%\Persistent\widget-snapshot.json`. Signing out replaces it with a signed-out empty state so personal text does not linger on the board. The widget shows two rows at small size, four compact one-line rows at medium size and four expanded rows at large size. Windows still owns its outer chrome and light/dark background, while the Adaptive Card mirrors the app's Upcoming heading, information order and accent treatment.

This feature is packaged-only. The portable build has no manifest registration, and Windows does not discover unpackaged widget providers. The packaging script publishes the provider into `Widget\`, isolated from the tray app. Both processes use the one Windows App Runtime the manifest requires, which the Store installs, so neither bundles it.

## Notifications

Windows owns notification backgrounds and text colors, so they follow Windows appearance rather than the app palette. Done and Confirm use Windows' green success button style when `AppNotificationButton.IsButtonStyleSupported()` reports support; other actions retain the standard system style.

**Off by default, per machine, and session-bound rather than guaranteed.** The setting is on the page's Settings screen ([Settings](#settings)). Its copy says plainly that reminders persist and alarms loop while the PC is awake with Persistent running, but the app cannot wake a sleeping or shut-down machine.

Only scheduled reminders become toasts. A reminder with no due date (the device alarm's `unscheduled` flag), and its escalation, are skipped when `OccurrenceSyncClient` reads the projection; the flyout lists them ([notification behaviour §5d](notification-behavior.md#5d-desktop-apps-leave-reminders-with-no-due-date-in-the-tray)).

`Persistent.Desktop/Notifications/` is the whole feature:

| File                                | Role                                                               |
| ----------------------------------- | ------------------------------------------------------------------ |
| `RealtimeClient.cs`                 | The host's own `/ws` invalidation and immediate-dismiss connection |
| `OccurrenceSyncClient.cs`           | Reads due, display-ready device alarms for recovery                |
| `NotificationPersistenceMonitor.cs` | Restores dismissed toasts, repeats nags and requests recovery sync |
| `ToastNotifier.cs`                  | Builds, inspects, replaces and removes `AppNotification` toasts    |
| `OccurrenceApi.cs`                  | The three notification actions: `ack`, `snooze` and `silence`      |
| `NotificationService.cs`            | Wires those together and owns the lifecycle                        |

**Why the host connects to `/ws` instead of letting the page do it.** The page has its own socket, but the WebView is suspended whenever the flyout is hidden, which freezes its JavaScript and drops that socket. A notification that could only arrive while the flyout was already open is useless. A host-owned connection means the suspend optimization above survives untouched: do not undo it to make the page notifications work. Browser notifications are unsupported, and this host-owned connection is the native Windows delivery path.

**The snooze durations are duplicated on purpose.** `ToastNotifier.SnoozeChoices` mirrors `SNOOZE_PRESETS` in `apps/web/src/lib/durations.ts`. That is a list of durations, not a rule (it cannot disagree with the server about anything) so it does not fall under the no-duplicated-contract rule the way a status rule or `reminderBodyText` would. Change one, change the other.

**Auth is borrowed, never stored.** `AppFlyout.GetSessionCookieAsync()` reads the session cookie out of the WebView2 profile per call. Nothing is cached and nothing is written to `settings.json`, so a refreshed session is picked up automatically and signing out simply makes every call fail. `/ws` authenticates from that cookie on the HTTP upgrade, exactly as a browser would.

**Moving to the public address.** When the hosted page on `https://persistent.dynamic-solutions.ca` sends `moveOrigin`, `SessionMove.cs` copies the profile's `persistent_auth` cookie to `https://persistent-reminders.app`, reads it back, saves that as the server (the same switch the Connection page makes) and reloads the flyout there with the page's carried-preferences fragment. Both addresses are fixed in the host (`SessionMovePolicy.cs`); any other configured server ignores the message, and a failed copy changes nothing. Notifications follow on their next reconnect, since they read the server and cookie per call and the original address keeps answering meanwhile.

**What it is allowed to know.** The socket carries invalidation signals, not a C# reminder model. The host then requests `/api/sync/occurrences?alarmsOnly=true`, whose `alarms` array is the same server-computed device presentation contract Android consumes. It contains ids, already-formatted title/body text, the due instant, alarm and De-escalate flags, and the soft nag interval. The server still owns checklist formatting, escalation state and every schedule/status decision.

**The toasts persist while the session can support them.** A soft firing uses `AppNotificationScenario.Default`, so its popup retracts automatically while the item remains in Notification Center. An inherent or escalated alarm uses `AppNotificationScenario.Alarm`, which keeps the popup visible and loops the Windows alarm sound. Both carry `AppNotificationPriority.High`, the strongest per-notification priority exposed by the Windows App SDK. This does not change the user-controlled Top, High, or Normal app setting in Windows. Every five seconds the monitor compares the tracked live set with Notification Center and re-shows anything the user dismissed. A soft firing with a nag interval is also re-shown when that interval elapses, raising it again with sound. Every minute, and after each socket connection or relevant event, the host re-pulls the active set so startup, reconnect and resume recover anything missed.

This is deliberately not Windows on-device scheduling. If the tray process is exited, or Windows is asleep or shut down, no new local notification is armed. Recovery starts once the process and network are available again. Android remains the only exact-alarm guarantee.

A toast that fails to build shows nothing at all, and the failure is one `Logger.Warn` deep in a background handler: easy to ship and never notice. That is not hypothetical: the snooze picker was created with **seven** items when Windows caps a toast combo box at **five**, so `AddItem` threw on the sixth, every toast build failed, and notifications appeared completely dead while the socket, the registration and the settings were all fine. See `MaxComboItems` in `ToastNotifier.cs`; the list is truncated defensively so the same mistake costs a short picker rather than the feature.

**The contract obligations it does carry**, from [`notification-behavior.md`](notification-behavior.md):

- **One toast per occurrence** (§4), tagged by occurrence id. Tagging by reminder would let a 13:00 dose replace an unconfirmed 09:00 one in the Action Center: the self-collapse the app exists to reject.
- **Done is a two-tap confirm** (§1). A toast button cannot ask a question, so the first Done re-shows the _same tag_ as a "Mark this done?" variant with Confirm / Not yet; only Confirm acks. Windows replaces a toast sharing a tag and group, so it reads as the buttons changing in place. When the projection carries `confirmDone: false` for an occurrence (the person turned the confirmation off for that reminder), the first Done acks directly, behind `SingleTapDoneGuard`. The host still decides nothing: it reads the server's answer.
- **Undo done is available in the hosted History view.** The server restores the selected occurrence and invalidates the alarm projection, so the existing host refresh recreates its notification. It adds no native scheduling rule.
- **A server `dismiss` clears the toast**, so confirming on the phone clears it here (`data-event-contract.md`).
- **De-escalate stops a Windows escalation alarm without confirming it.** The server returns the occurrence to its soft persistent notification and prevents that firing from escalating again.
- **A dismissed toast returns.** The monitor reads Notification Center rather than assuming its in-memory post still exists. Configured soft nags re-alert on their own interval; Alarm scenario audio loops continuously.
- **A failed action leaves the toast up.** The occurrence is still unconfirmed, and clearing it would claim something was done that wasn't.

**Registration has a visible side effect.** `AppNotificationManager.Register()` creates a Start-menu shortcut when unpackaged (that is how Windows attributes a toast to an app) so it runs only once the user has turned notifications on, not at every startup. Packaged builds need the `windows.toastNotificationActivation` and `windows.comServer` entries in `Package.appxmanifest` instead; without them the toasts appear and then do nothing when clicked. **The activator CLSID in that manifest must never change**: it is how Windows routes a click on a toast already sitting in the Action Center back to this app.

## Storage

- `%AppData%\Persistent\settings.json`: host settings only (server URL, theme, flyout geometry, pin, notification toggle + snooze default). No credentials, and **no start-at-sign-in**: Windows owns that one, and it is read from the OS.
- `%AppData%\Persistent\WebView2\`: the WebView2 profile. This is what keeps the user signed in across restarts (the session cookie lives there, in the browser's own store) and what lets the service worker render offline. **Never point it at a temp folder.** "Clear saved sign-in" on the Connection page is `Profile.ClearBrowsingDataAsync()`: a local sign-out that touches nothing server-side.
- `%AppData%\Persistent\logs.*.txt`: NLog output.

## Building and releasing

The Linux development container includes the .NET SDK for non-XAML C# checks and runtime-pack resolution, but cannot perform a full WinUI build or run the Windows application. `npm run validate` does not cover C#. The CI workflow `.github/workflows/build-msix.yml` compiles both platforms on `windows-2025` for every push/PR touching `apps/desktop`; treat a red run there the way you would a failed `npm run validate`.

`apps/desktop/global.json` selects SDK 10.0.403 or later stable .NET 10 servicing versions. winui-app-kit's shared targets, imported by `Directory.Build.targets`, also enforce the SDK floor when the Windows bridge invokes MSBuild outside that file's directory, and the kit raises both floors for every Windows app. Self-contained publication rejects resolved core runtime packs below 10.0.14, while leaving later patches and architecture selection to the SDK. Run `bash apps/desktop/tools/runtime-security/verify.sh` to check both application projects and architectures without executing Windows code. This supplements full Windows compilation, packaging and installed startup checks; it does not replace them.

- Local WSL workflow: `npm run verify:desktop`, `npm run package:desktop:dev` and `npm run install:desktop`. See [the shared Windows build guide](https://github.com/Dynamic-Solutions-Canada/windows-build-tools#readme).
- Icons: `npm run icons` writes the app `.ico`, the in-app PNG and every MSIX image from `assets/brand/icon.svg` and `icon-mono.svg` (see [App icons](development.md#app-icons)); they are committed. The build's prepare step, `Persistent.DesktopMSIX\generate-widget-screenshot.ps1`, renders only the widget picker preview. **Start at sign-in works in the portable build**, via the unpackaged fallback in `StartupManager`: no MSIX `windows.startupTask` exists, so it writes `HKCU\…\Run` with this executable's absolute path. That path is the catch: a portable build lives wherever it was unzipped, so a newer download in a new folder would leave the entry aimed at the old copy. `RefreshRunKeyPath()` runs at launch and re-points an _existing_ entry at the running executable, so whichever copy you last opened is the one that starts at sign-in.

- **Testing: `.\publish-portable.ps1`.** A self-contained unpackaged build: unzip and run `Persistent.Desktop.exe` on a clean Windows 11 machine with nothing installed first. `SelfContained` bundles .NET and `WindowsAppSDKSelfContained` bundles the Windows App SDK runtime; **both** are required, because without the second the app dies at startup with a missing-runtime error that reads like a crash. It is unsigned, so SmartScreen warns about an unknown publisher (the bundled `READ ME FIRST.txt` says so in plain language). Every CI run uploads this zip as an artifact for both architectures, so any commit can be tried without tagging a release.
- **A GitHub release carries the portable zip and nothing else. MSIX is for the Store.** The two packages are not interchangeable: the Store wants an _unsigned_ one carrying the real Partner Center identity (`build-msix.ps1 -Upload`, driven by `store-publish.yml`), while `build-msix.ps1` without `-Store` rewrites the identity and signs with a local development certificate. The shared WSL workflow supplies the same preserved signer used by the other Windows apps. A release used to attach that second one, which asked anyone downloading it to trust a certificate off the internet and was not the Store package either, so it served neither audience. Nothing builds a sideload MSIX in CI now; `npm run install:desktop` exercises that path constantly during development instead.
- **`build-msix.ps1` packages externally**, which is why it must not pass `-p:WindowsPackageType=MSIX`. The SDK rejects that unless the _project_ declares an `<AppxManifest>` item (`Microsoft.Windows.SDK.BuildTools.MSIX.Packaging.targets`, whose error message reads backwards), and this script publishes a plain layout, writes the manifest into it, then runs `makeappx`, so the project stays unpackaged during publish. The first tag ever cut (`desktop-v0.2.0`) failed on exactly that flag.
- **Manifest localization needs a package-root index.** The host publish produces `Persistent.Desktop.pri`, which cannot by itself satisfy localized manifest references for the Store identity. After the final identity is written, `package-resources.ps1` generates the canonical nine-locale metadata and merges it with exactly one completed host PRI. The supported PRI indexer consolidates the old map into the primary map named for the package identity. This preserves the host's resource names, qualifiers, paths and embedded XAML values while keeping the original host PRI alongside it. The root must include these host resources because default WinUI resource lookups use the primary map. A metadata-only index or a loose-XBF scan would break that contract. Packaging validates both the layout and the unpacked finished MSIX before signing/bundling, requiring all manifest values/defaults, original host candidates and unchanged standalone host PRI bytes. This prevents recurrence of the Store `0.6.0` rejection, whose keys existed in the assembly PRI but had no package-root index.
- **The release job's `files:` globs must be recursive.** `upload-artifact` roots each artifact at the least common ancestor of its paths (`apps/desktop` here) so the assets come back one level down (`release/*.zip`) and a flat `artifacts/*.zip` matches nothing. That is not hypothetical: `desktop-v0.2.0` first published with **zero assets** while the job reported success, because `action-gh-release` only warns on an unmatched pattern. `fail_on_unmatched_files: true` now makes that fatal: an empty release is worse than a failed run, since the in-app update check would offer it.
- Package: `.\Persistent.DesktopMSIX\build-msix.ps1` (`-Store` for a Store upload, `-Upload` for both architectures at once); a signed sideload build takes `-CertPath` and `-CertPassword`, which `npm run package:desktop:dev` passes. MSIX is for shipping, not testing: sideloading it means trusting the dev certificate first. It buys a real install, a Start menu entry and the `windows.startupTask` registration; unpackaged, "start at sign-in" falls back to the per-user `Run` key (`Classes/StartupManager.cs`), so that feature works either way.
- Release: write and approve `release-notes/desktop-X.Y.Z.md` and its six translations (`npm run check:notes`; see `release-notes/README.md`), commit them with the bump of `<Version>` in `apps/desktop/Directory.Build.props`, then tag `desktop-vX.Y.Z`. The release job and `store-publish` both refuse a version without them. The tag prefix keeps desktop releases from colliding with the Android (`android-vX.Y.Z`, and `vX.Y.Z` before that lane) and product tags in this same repo, which is also why `UpdateService` reads the release _list_ and filters by prefix instead of calling `releases/latest`.
- **Desktop releases pin `make_latest: false`** (and the Android workflow pins `true`). The two series interleave by date, so GitHub's default gave "Latest" to whichever shipped most recently, which is how `desktop-v0.2.3` came to answer `/releases/latest`. It remains the Android download page. The legacy Android updater endpoint now returns `null` because GitHub distributes the Google-signed Play APK, which cannot replace the old direct package. Keep the pin so the Android download link does not land on a desktop release. `UpdateService` is unaffected either way, but don't drop the pin to "simplify".

MSIX requires a new version for changed content. The shared WSL helper allocates a staging-only dev revision; bump the tracked version for releases only.

## The Microsoft Store

The app ships on the Store as product **9PCX2XGQ7CJS**, published by Dynamic Solutions Canada alongside the sibling WinUI apps (Repilot, Little Launcher, ImmichDrive). Everything here follows what those three already do; where this one differs, it says why.

**It is live**, first published 2026-08-19 with 0.4.0. So the manual first submission described below is history, and `store-publish.yml` is the route from here: the msstore CLI can update a product that already exists, which is the one thing it could not do before. That workflow works for this app precisely because Persistent is **free**: the CLI cannot submit a paid app, which is why the sibling paid apps still release by hand (Repilot's own `store-publish.yml` says so in its header and is disabled for it).

**Identity is not a detail.** `Package.appxmanifest` carries the real Partner Center values, and the Store rejects a package that differs from them by a character:

| Field                             | Value                                           |
| --------------------------------- | ----------------------------------------------- |
| `Identity/Name`                   | `27766TechnicallyReal.Persistent`               |
| `Identity/Publisher`              | `CN=C21E6CEF-D0D1-4497-93F9-3718D054DA0E`       |
| `Properties/PublisherDisplayName` | `Dynamic Solutions Canada`                      |
| Package family name               | `27766TechnicallyReal.Persistent_gfb69tsnc4jnp` |

The legacy `TechnicallyReal` text in the package name and package family is part of the app's immutable Store identity. It must not be renamed when the publisher display name changes.

**`build-msix.ps1` selects packaging identity and signing explicitly.**

Signed builds (everything except `-Store`) need `-CertPath` and `-CertPassword` passed in; the build tooling supplies the shared dev certificate. The script has no default certificate or password and never creates a self-signed one, so it stops before any work when either is missing.

- Default (**sideload**): rewrites `Name` to `Persistent.Desktop` and `Publisher` to the dev certificate's subject, then signs. Both attributes have to move together: the package family name is a hash of the pair, and Windows refuses to install a package whose declared `Publisher` is not the subject of the certificate that signed it. The rewrite goes through the XML DOM rather than a `-replace`, because `Name="..."` also appears on `TargetDeviceFamily` and on every `Capability`.
- `-Store`: leaves the Partner Center identity alone and does not sign at all. The Store re-signs at ingestion, so any signature applied here is discarded.
- `-StoreIdentity`: retains the Store identity and signs a single-architecture Release bundle with a matching publisher certificate. Use `npm run install:desktop -- --store-identity` to update the Store installation in place without publishing. Release sideloads may remain installed; separate dev test packages should be removed after verification.
- `-Upload`: implies `-Store`, builds x64 and ARM64, then verifies a single `.msixbundle` contains both before wrapping it in `.msixupload` for `msstore publish`. The loose per-architecture `.msix` files remain for manual Partner Center uploads. The earlier upload container held both loose packages, but Partner Center treated the 0.5.5 submission as x64 only and left ARM64 on 0.5.1.

**Two things the packaged build needs that `dotnet publish` will not do for you.** Both were found by installing a package for the first time on 2026-08-19; until then every MSIX this repo had ever produced started and exited in under a second, and CI could not tell because its packaging step is `continue-on-error` and nobody installed the artifact.

- **Compiled XAML (`.xbf`) has to be copied into the layout by hand.** `dotnet publish` emits it into the RID _build_ directory and leaves it out of the publish output. Without it the process dies in the `App` constructor, where `InitializeComponent` cannot find its markup, which is before `OnLaunched`, so before NLog and before `StartupDiagnostics`. The symptom is nothing at all: no dialog, no Application event, no `startup.log`, just an AppX container created and destroyed in the same second. `build-msix.ps1` now throws if it finds no `.xbf` to copy, because a silent version of this bug already cost one release.
- **The Windows App SDK auto-initializer has to be suppressed** (`-p:WindowsAppSdkBootstrapInitialize=false`). The project is `WindowsPackageType=None`, which injects a bootstrapper whose job is locating the framework for an _unpackaged_ process; a packaged app must not run it. The sibling apps suppress it by publishing with `WindowsPackageType=MSIX`, which is not available here: `EnableMsixTooling` is on, and that makes the SDK demand an `<AppxManifest>` item the project deliberately does not have.

**The packaged build declares a dependency on the Windows App Runtime**, unlike the portable build which carries its own copy. `build-msix.ps1` publishes with `SelfContained` but not `WindowsAppSDKSelfContained`, so without the `<PackageDependency>` on `Microsoft.WindowsAppRuntime.2` the app installs cleanly and then dies at startup on any machine that has never had it. The tray app and the widget share that one framework; the widget's .NET runtime and projection assemblies are still published under `Widget\`, apart from the tray app's.

**winui-app-kit sets the Windows App SDK version** for both projects, with the other shared package versions and the build settings, through the three `Directory.*` files in `apps/desktop`. When a kit update raises it, raise the dependency's `MinVersion` in `Package.appxmanifest` too: `build-msix.ps1` compares the two and fails with the value to set. The kit's build targets also keep the Windows ML files that come with the Windows App SDK out of the package, because the app does not use them and the runtime supplies them anyway. The portable build bundles the runtime, so it still contains them.

**The first submission is manual, and only the first.** Microsoft's prerequisites for the CLI and the GitHub Action state that "the app you want to update must already be published and live in Microsoft Store": the tooling updates an existing product's package, and cannot supply the age rating, pricing and availability, or properties that a never-published product needs before certification will accept it. So version one goes up by hand:

1. `.\Persistent.DesktopMSIX\build-msix.ps1 -Upload`
2. Upload the two per-architecture `.msix` files in the Partner Center UI, **not** the `.msixupload`, which does not upload reliably through the web form.
3. Complete the listing, age rating, and pricing/availability, submit, and wait for it to go live.

**Updates after that are automated** by `.github/workflows/store-publish.yml` (manual dispatch, `draft` by default). This is the one Dynamic Solutions Canada app where that works: the `msstore` CLI supports **free** products only, and the paid siblings fall back to a manual upload every time. If Persistent ever gains a price, the workflow stops working and the fallback is dragging the two `.msix` files into Partner Center. It needs four repository secrets (`AZURE_AD_TENANT_ID`, `AZURE_AD_APPLICATION_CLIENT_ID`, `AZURE_AD_APPLICATION_SECRET`, `SELLER_ID`) which can be set with `apps/desktop/set-ci-secrets.sh` from the development container. The public promo submodule needs no separate checkout credential.

**The client secret expires, and nothing will tell you.** Entra credentials last 24 months at most, and there is no call that answers "when does mine expire?": reading an app registration's own `passwordCredentials` needs Graph permissions the Store credential does not have and should not be given. So `set-ci-secrets.sh` prompts for the date when it sets the secret and records it as the `STORE_SECRET_EXPIRES` repository _variable_; `credential-expiry.yml` checks it weekly and fails the run from 60 days out, and `store-publish.yml` warns on it in passing. The two cannot drift, because rotating the secret is what updates the date. It is a variable rather than a secret deliberately: an expiry date is not sensitive and the warning has to be able to print it.

That workflow does not open an issue on purpose. A failed scheduled run already emails the owner, and this repository is public: an issue stating exactly when the publishing credential lapses is free reconnaissance for anyone watching.

Note for anyone porting that script back to a sibling repo: `gh secret set` reads stdin only when `--body` is **absent**. `--body -` does not mean "read stdin": it stores a literal hyphen and silently discards the pipe.

The names match Little Launcher's rather than describing this workflow, because the same Entra app registration and seller account back every Dynamic Solutions Canada app. A rotation is then the same four values in every repo. They cannot be copied between repos programmatically: GitHub returns secret _names_ only, never values, and the script deliberately never writes them to disk.

The Entra app registration behind them must be added under Partner Center → Account settings → User management → Microsoft Entra applications with the **Manager** role. Without that role authentication succeeds and submission is refused, which is the single most missed step.

**Updating splits by install type** (`Services/UpdateService.cs`). Unpackaged copies check GitHub Releases and get a link; packaged copies go through `StoreContext`, which installs in place. Offering a GitHub download beside a Store install is the alternative update mechanism Store policy exists to stop. Two traps in that code are load-bearing and documented at the call site: a listed `StorePackageUpdate` reports the version _already installed_, so requiring it to be newer means never offering an update at all; and download and install must be two separate calls, or a tray app that never exits hides the download behind a wait that cannot resolve.

**The app comes back after a background Store update.** The Store can close the running app to update it, and Windows reopens only apps that asked for it, so `MainWindow` calls `RegisterApplicationRestart("--silent")` at every start (app standards TRAY-10). It returns to the tray with no window. Windows skips the restart when the app ran for less than 60 seconds, and may also use it after a crash.

### Approved Store screenshot refreshes

`store-assets/manifest.json` owns the four ordered desktop captures. The capture workflow in `store-assets/README.md` uses synthetic data in the actual default-size flyout with wallpaper and taskbar visible. `store-publish` first uploads a package draft, then `scripts/deploy/publish-windows-store-assets.mjs` attaches the approved screenshots and the version's `release-notes/desktop-<version>` notes, in every listing locale, before committing in publish mode. The combined upload uses the exact `.msixupload` package name registered by the CLI. Other listing fields, logos, languages, pricing, and package policy are preserved. Draft mode does not submit for certification. The local `--check` path validates assets without credentials or remote calls.

## The `external/promo` submodule

`apps/desktop/external/promo` is a public git submodule (`Dynamic-Solutions-Canada/apps-promo`) shared with the sibling Store apps. It supplies the settings window's "Our other apps" page as a shared-items project imported by `Persistent.Desktop.csproj`, and hides whichever app it is running inside by package family name.

The page loads the public manifest and icons from GitHub when opened, then persists the last successful set in app-local storage. Bundled data is the offline first-run fallback. This lets new promotions reach existing installs without rebuilding the desktop app. CI still checks out with `submodules: true` because the csproj imports the shared page unconditionally.

From apps-promo v2 the page takes three styles from its host (`PageContentStyle`, `PageTitleStyle` and `CardBorderStyle`). `App.xaml` defines them with the spacing of Persistent's own settings pages, until the app moves to winui-app-kit and merges the kit's shared styles instead.

The same submodule supplies stable product IDs, platform-specific HTTPS links, and bundled catalog assets to the hosted web/Android "Our other apps" page. Both consumers preserve the manifest's canonical app order while hiding their own product. The generator's `appOrder` and name/blurb overrides keep ordering and publisher-approved names consistent across refreshes. The WinUI page retains its original destination and package-family fields for compatibility.

## `EnableMsixTooling` is required for the unpackaged build too

`Persistent.Desktop.csproj` sets `<EnableMsixTooling>true</EnableMsixTooling>` even though the app runs unpackaged (`WindowsPackageType=None`). The name is misleading: it is what enables the PRI tooling that indexes the compiled XAML (`.xbf`) into the app's assembly resource index, currently `Persistent.Desktop.pri`.

Without it the build and publish both succeed (CI was green) and then the app dies at runtime constructing its first window:

```
Microsoft.UI.Xaml.Markup.XamlParseException: XAML parsing failed.
   at Microsoft.UI.Xaml.Application.LoadComponent(...)
   at Persistent.Desktop.MainWindow.InitializeComponent()
```

The exception names no file and no line, and `MainWindow.xaml` is an empty `<Grid/>`, so it reads like a XAML bug. The published folder lacked the app's resource index and contained only framework indexes, so `LoadComponent` could not resolve compiled XAML. If this recurs, check the host PRI beside the executable before looking at the markup. For an MSIX, also verify the package-root `resources.pri` primary map contains all original host candidates. The two indexes serve distinct build/package contracts; finding an XBF key in a secondary map is insufficient.

## Residual risks

- **WebView2 runtime.** Evergreen ships with Windows 11, so this is a non-issue on the target. `AppFlyout` still shows an explanatory panel rather than an empty box if initialization fails.
- **Runtime coverage is scoped.** `npm run install:desktop` builds, installs and launches the working tree on Windows. That catches packaging and startup failures, but interactive flows such as light dismiss and the Google sign-in popup still need a person or UI automation to exercise them.
- **A failed toast registration now turns the setting off.** `NotificationService.Sync` corrects `DesktopNotifications` when `Enable()` cannot register, so the toggle never reads "on" while nothing can be delivered. That write re-enters `Sync` through the property's own change side-effect; it terminates because the second pass reads the value just written and takes the `Disable` branch. The breadcrumb is still in startup.log ("notifications: toast registration FAILED").
