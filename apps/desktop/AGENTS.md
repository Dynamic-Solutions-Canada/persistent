# Desktop guidance (`apps/desktop`)

WinUI 3 (Windows App SDK) tray app that hosts the Persistent PWA in a WebView2
flyout. Architecture, and the reasoning behind the WebView decision, live in
[`docs/desktop-architecture.md`](../../docs/desktop-architecture.md): read that
first.

## Standards

This app follows the Windows stack index of the shared standards, https://github.com/Dynamic-Solutions-Canada/app-standards/blob/main/stacks/windows.md, on top of the root file's web standards. Where this file differs, it says why.

**This is C#, so `npm run validate` does not cover it.** From the WSL
repository root, `npm run verify:desktop` runs a full Debug compile with Windows
tools, including XAML. `npm run package:desktop:dev` makes a signed dev MSIX;
`npm run install:desktop` builds, updates in place and launches on Windows.
Use `-- --skip-build` to reuse the last successful dev package. All staging is
under the Windows user's C: TEMP and is cleaned after use; there is no D: checkout.
Use the `desktop` skill, which links the shared Windows build guide, before building or installing.

Before committing changes to XAML, code-behind or packaging, install and check
the changed runtime behavior. Compilation does not establish startup or UI behavior.
`npm run verify:desktop:csharp` retains the fast Linux non-XAML compile check;
it is an additional check and excludes generated XAML code.
CI still checks both platforms on `windows-2025`.

## The rule that keeps this app small

**Anything that belongs to a reminder belongs in the PWA, not here.** The host
owns windows, the tray, and which server to load: nothing else. If you find
yourself adding a C# model of a reminder, a REST call for domain data, or a
second implementation of a done/snooze rule, stop: that is the mistake this design
exists to avoid (see `docs/notification-behavior.md`: every surface must
converge, and the surface that _is_ the web client cannot diverge).

Concretely, do not add: DTO mirrors of `@persistent/shared`, native reminder
policy, or a second implementation of a done/snooze rule. A bounded native
presentation may consume display-ready strings produced by the PWA, as the
widget does, but it must not infer state from them.

**`Notifications/` and the read-only widget are bounded exceptions**, and they
are bounded on purpose.
Persistent Windows notifications (off by default) need three things the rule
would otherwise forbid: a `/ws` invalidation client, a narrowed read of the
server-computed device alarm projection, and `POST`s to
`/api/occurrences/:id/{ack,snooze,silence}` behind the toast buttons. What keeps
it from becoming the mistake:

- It reads **display-ready device alarms**, never a reminder model, a schedule or
  a status rule. The API computes checklist text, alarm/escalation state, whether
  De-escalate applies, and the nag interval. Re-implementing any of those in C# is
  the drift this design exists to prevent.
- It decides **nothing** about whether an action is allowed; the server's 409 is
  the answer, and a rejection is reported, not worked around.
- The one user-facing rule it owns is the **two-tap Done**
  (`docs/notification-behavior.md` §1), implemented by replacing the toast with a
  confirm variant. A toast surface that acked on first click would diverge from
  every other surface, which is the thing that must never happen. The one case
  where it does ack on the first click is when the server's projection says so
  (`confirmDone: false`, the person's own setting for that reminder), which every
  surface honours alike; the host never works that out for itself.

The widget receives at most four already-selected, already-formatted Upcoming
rows through the bridge. Its shared C# contract contains only display strings,
not a reminder DTO, schedule, status or action. Keep both exceptions bounded to
server-produced presentation contracts. Anything else about a reminder still
belongs in the PWA.

**Host settings rendered by the page are not an exception to this rule, they are
the same rule pointed the other way.** `HostSettings` sends this app's own
settings to the PWA to display, and takes back what the user changed. No domain
state or credentials cross that channel, and the host stays the only owner and
writer of `settings.json`; the page holds no copy and persists nothing.

## Layout

| Path                                                  | Role                                                                                                |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `Directory.Build.props`                               | `<Version>`: single source of truth; imports winui-app-kit's shared build settings                  |
| `Directory.Packages.props`                            | Package versions; the Windows App SDK, NLog and the MVVM toolkit come from winui-app-kit            |
| `Persistent.Desktop/App.xaml.cs`                      | Entry point; single-instance mutex; NLog wiring                                                     |
| `Persistent.Desktop/MainWindow.xaml.cs`               | Invisible tool window: tray icon, menu, app lifetime                                                |
| `Persistent.Desktop/Windows/AppFlyout.xaml.cs`        | The flyout + the warm WebView2 (the actual product)                                                 |
| `Persistent.Desktop/SettingsWindow.xaml.cs`           | On-demand `NavigationView` + `Frame`                                                                |
| `Persistent.Desktop/Pages/`                           | `ConnectionPage`, `AppSettingsPage` (the nav cog), `AboutPage`                                      |
| `Persistent.Desktop/Classes/Settings/HostSettings.cs` | The settings the PWA's own Settings screen shows and writes                                         |
| `Persistent.Desktop/Notifications/`                   | Session-bound persistent notifications: `/ws` invalidation, alarm sync, toast monitor and actions   |
| `Persistent.Widget/`                                  | Packaged, read-only Windows 11 Upcoming widget provider                                             |
| `Persistent.Widget/NativeMethods.cs`                  | Widget-process-only COM and window messaging P/Invoke                                               |
| `Shared/WidgetSnapshot.cs`                            | Validated display-only file contract shared by the host and widget process                          |
| `Persistent.Desktop/Classes/NativeMethods.cs`         | **All** Win32 P/Invoke                                                                              |
| `verify-csharp.sh`                                    | Linux compile-check of the non-XAML C# (`npm run verify:desktop:csharp`)                            |
| `../../scripts/windows-build`                         | Shared disposable Windows build/install bridge (`npm run install:desktop`)                          |
| `set-ci-secrets.sh`                                   | Sets the Store publishing secrets (run from the development container)                              |
| `tools/csharp-check/`                                 | The project + XAML stubs that check drives; not in the .slnx, not built by CI                       |
| `Persistent.Desktop/Services/UpdateService.cs`        | Update check; GitHub when unpackaged, `StoreContext` when packaged                                  |
| `publish-portable.ps1`                                | Self-contained unpackaged build (**the one to use for testing**)                                    |
| `Persistent.DesktopMSIX/`                             | Manifest + `build-msix.ps1` + `generate-widget-screenshot.ps1`; `Images/` is `npm run icons` output |
| `external/promo/`                                     | Public submodule: the shared "Our other apps" page                                                  |
| `external/winui-app-kit/`                             | Public submodule: shared build settings, package versions, notices and Store screenshot tools       |

## Conventions

- **The WebView is created once, at startup, and shown/hidden: never rebuilt.**
  Opening is then instant and lands the user where they left off. While hidden it
  is suspended (`TrySuspendAsync`), so it costs little to keep around: that is
  affordable because no background feature needs the page continuously. The
  widget may wake it briefly for a bounded refresh, then suspends it again.
- **Settings**: one `[ObservableProperty]` partial property per setting on
  `UserSettings`, PascalCase, with a sensible default; side-effects go in a
  partial `On<Name>Changed` guarded by `if (_initializing) return;`.
  `SettingsManager` serializes to `%AppData%\Persistent\settings.json`. Keep this
  file free of credentials: the session lives in the WebView2 profile.
- **A setting the user came to Settings for is shown by the PWA, not by a native
  page.** Notifications, start-at-sign-in, the flyout size and placement, and the pin go through
  `HostSettings` and render in `apps/web/src/native/desktop-settings/`; the
  native window keeps only what has to survive the page not loading (the server
  address, About) and what the page cannot see (this window's theme). Adding a
  setting means a field in `HostSettings.BuildMessageJsonAsync`, a validated branch
  in `ApplyAsync`, and a control in the web card, not a new native page. Full
  reasoning, including why the host always echoes what it holds, is in
  `docs/desktop-architecture.md`.
- **P/Invoke** lives only in `Classes/NativeMethods.cs`, grouped by DLL with a
  header comment. The separately compiled widget process follows the same rule in
  its own `NativeMethods.cs`; do not bury declarations in provider logic. Prefer
  `[LibraryImport]` for new declarations (the class must then be `partial`).
  Always `DestroyIcon` an HICON you create.
- **Icons**: load a generous frame (32 for the tray/small slot, 64 for
  `AppWindow.SetIcon`), never 16: the shell downscaling stays crisp, upscaling
  does not. In-app XAML `Image` sources use the high-res PNG, not the `.ico`.
- **PowerShell build scripts must be ASCII.** Windows PowerShell 5.1 reads a
  BOM-less `.ps1` as ANSI, so a UTF-8 dash or curly quote inside a string breaks
  parsing in ways that are hard to spot.
- **Failure paths get an NLog line, not a silent `catch`**: the same rule as the
  API. The app has no window at startup, so a swallowed exception is invisible;
  `StartupDiagnostics` exists because of exactly that. Keep a bare `catch` only for
  genuinely cosmetic things, and say so in a comment.
- `global::` does not parse inside interpolated strings: assign to a local first.
  Fully-qualify `Microsoft.UI.Xaml.Visibility` / `FocusState` in page code-behind.
- Bump tracked `<Version>` in `Directory.Build.props` for releases only. The
  shared helper increments a dev revision in disposable staging. Releases are
  tagged `desktop-vX.Y.Z` so they don't collide with the Android `vX.Y.Z` tags.
- **Pre-release check (TEST-9) before a `desktop-vX.Y.Z` tag.** Install a dev-signed build in the `win11` VM (`npm run package:desktop:dev` on the Windows build host, then the shared `vm/app-test` helpers; never the Windows host's own desktop) and record what was seen. Remove an item once a release has checked it. Checked on 2026-11-19 with 0.6.1.1: the About page's six links in order (dark screenshots taken), Support and Third-party notices opening the default browser, the flyout loading the app, and Google sign-in opening in the app's own popup, not the browser. Checked on 2026-11-23 with 0.7.0.1: the installed package's publisher display name reads "Dynamic Solutions (CA)", and after tray menu > Reload a click on a notification in Notification Center opens that reminder in the flyout. Checked on 2026-11-30 with 0.7.1.1: the package installed and launched, and the window before sign-in loaded the hosted sign-in page. Checked on 2026-12-03 with a 0.7.1.1 dev build of the 0.7.2 change: the package installed and launched; across a switch from 100% to 200% display scaling and back, the window before sign-in opened at the same sizes as the previous build, and the Settings window reopened at 1520 x 1200 at 200% (the previous build kept 760 x 600). Opening on a second display with different scaling was not tested, since the VM has one display. 0.7.2 was released without the item below. Checked on 2026-12-03 with a 0.7.2.1 dev build of the 0.7.3 change, on Ryan's own desktop with his consent rather than the VM: against a local server running the new page, eight opens each appeared only after the page reported a fresh frame, with no flash of the old list; against the older production page each open fell back after 300 ms. 0.7.3 was released without the item below, again at Ryan's request. Checked on 2026-12-09 with a 0.7.3.1 Store-identity build of the 0.8.0 change, on Ryan's desktop with his consent (the `win11` VM lacked memory on home): updating over his Store copy, which was signed in on `persistent.dynamic-solutions.ca`, moved the session to `persistent-reminders.app` one second after launch and reopened signed in, with the widget refreshed and no warnings in the log. 0.8.0 was released without the Third-party notices check. Checked on 2026-12-12 in the `win11` VM with a 0.8.0.1 dev build of the 0.9.0 change (Windows App SDK 2.7.0): updating over a signed-in 0.8.0 build kept sign-in, settings and the pinned widget; with UAC on, notifications showed, snoozed and completed as in 0.8.0, one-click Done completed only one of two reminders on a fast double activation, and a reminder with no due date showed no notification; About > Third-party notices opened the bundled `THIRD-PARTY-NOTICES.txt` in Notepad from both the MSIX and the portable build. Nothing is outstanding.
  - `win11` runs with UAC off (`EnableLUA` 0), so every process is elevated, and Windows App SDK notifications are not supported for elevated processes: `AppNotificationManager.IsSupported()` is false and `Show` posts nothing, with no error. To check notifications there, set `EnableLUA` to 1, restart the guest, launch the app from the desktop session (`shell:AppsFolder`), and set it back to 0 and restart afterwards, while holding the VM lock.
- **Store identity in `Package.appxmanifest` is the Partner Center identity** and
  must not be "tidied". `build-msix.ps1` rewrites it for default sideload builds;
  `-Store` leaves it alone and skips signing. Explicit `-StoreIdentity` signs a
  Release bundle with a matching certificate for an in-place Store update.
  Full detail, including why the packaged build
  needs a `<PackageDependency>` the portable one does not, is in
  `docs/desktop-architecture.md`.
- **This app is packaged as well as portable, so anything install-shaped has two
  answers.** Startup registration, update checks and app data all branch on
  whether `Package.Current` exists. When adding another, branch it too rather than
  assuming the portable case; put the packaged path behind the same
  try/catch idiom the existing ones use.
- **`external/promo` and `external/winui-app-kit` are submodules, and the build imports both
  unconditionally.** Clone with `--recurse-submodules`, and keep `submodules: true` on any new
  workflow that builds this app.
- Use the common root npm desktop commands from WSL. Windows tools build the
  temporary copy; existing packaging scripts remain release internals.

## Changing the web side too

Host behavior that depends on the page lives in
`apps/web/src/native/desktopBridge.ts`. All three hosts load the **same** hosted
bundle, so it is runtime feature detection, never a build flag.
`isDesktopHost()` must stay distinct from `isNative()` (Capacitor is absent here,
so `isNative()` is false in this host).

**The page ships ahead of this app.** The bundle is hosted and updates itself,
while the running `.exe` may be an older portable build or a Store update the user
hasn't taken. So the page must degrade when the host doesn't answer, rather than
assume it will. A host too old to know `getHostSettings` never replies, and the
Settings card hides itself (`useHostSettings.ts`). Any new page->host request needs
the same shape. Never write a version compare instead.
