# Alarm architecture (the persistence guarantee)

This is the most important design doc in the project. Read it before changing
anything about how reminders fire.

## Presentation language

Android shares the canonical bundled catalogs with the web and server. Native `getLocale`/`setLocale` and `localeChanged` are additive; Android 13+ uses its OS per-app picker, while earlier versions migrate a missing private override from hosted-web storage once. Existing native state, including a Match device reset, wins over later fallback reads. Background sync requests and device registration carry the resolved device language. Alarm projections retain literal `baseBody` plus a designated application template; FCM escalation instead carries one legacy display `body` and a UTF-16 `bodyRange` so a closed client can relocalize without duplicating reminder content. Invalid/missing ranges retain legacy display verbatim. FCM's [4096-byte limit](https://firebase.google.com/docs/cloud-messaging/error-codes) counts keys and values; this representation has bounded metadata overhead and does not truncate independently oversized content. Notification channel identities, permission behavior, alarm instants and queued actions are unchanged. See [localization](localization.md).

## Native appearance

The hosted app mirrors a display-only `NativeAppearance` palette through
`AlarmPlugin.setAppearance`, independent of authentication or reminder sync.
Both resolved palettes are persisted in separate device preferences. Match
system resolves against Android's current night mode when an alarm appears,
including while the WebView is closed or offline, and defaults to Enjoy Light
and Enjoy Dark. Fixed Enjoy, Classic Light, Classic Dark, Navy, Forest, and Plum
selections retain their chosen colors.

`AlarmUi` uses the same concrete background, surface, text, border and accent
colors as the web app. Done and Confirm done use the semantic success color.
Attached views subscribe to preference and system appearance changes and restyle
in place, preserving the ringing queue, confirmation state, custom snooze amount
and selected unit. System bars and date/time pickers use the selected light/dark
appearance. The main WebView shell also applies the persisted palette on launch,
resume, and hosted appearance updates, keeping status icons and the gesture bar
readable in both light and dark themes. Platform picker controls retain their
system styling.

The edge-to-edge WebView keeps its themed background behind the system bars.
`WebViewSystemInsets` publishes the actual overlapping native bar/cutout dimensions
as CSS properties after layout and page loads. Shared web `safeArea.ts` takes the
greater of those values and browser `env()` insets, keeping header and navigation
controls clear on older WebViews without adding padding twice. Insets are returned
unconsumed so the platform can continue resizing the keyboard viewport. Deploy
the corresponding hosted web helper before releasing this native fallback.

Capacitor 8's built-in SystemBars plugin also handles insets and bar style. It pads
the WebView's parent by the keyboard height, and on Android 15 and later by the bars
too when the WebView predates version 140 or the page lacks `viewport-fit=cover`; it
resets the bar icons to the system night mode on load and on every configuration
change. `MainActivity` re-applies the app's own appearance after both, so a theme
chosen in the app keeps readable bar icons.

Android shade notifications request the selected palette's accent with
`NotificationCompat.Builder.setColor`; the OS controls their backgrounds and
final rendering. Appearance updates re-post existing notification ids in place,
retaining timestamps and suppressing fresh alerts. They do not reschedule alarms,
change confirmation state, restart audio, or cancel notifications. Windows toasts
likewise retain system-rendered backgrounds.

Older wrappers can still load the new web bundle without implementing the bridge;
the app logs an appearance-sync warning and remains usable. Full native appearance
support requires the updated Android or Windows wrapper.

## The hard reality

Truly **undismissable** notifications and a **repeating alarm sound while the app
is closed** are native-OS capabilities. Browser notifications cannot meet that
contract, so Persistent does not support them. We split responsibilities:

| Surface                    | Role                                              | Guarantee                                                                                                                              |
| -------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Web / PWA                  | manage reminders                                  | **none**: install a native app to be alerted                                                                                           |
| Windows native             | tray access + persistent notifications and alarms | **session-bound**: returns after dismissal, repeats configured nags and loops alarm audio while the PC is awake and the app is running |
| Android native (Capacitor) | notifications + alarms                            | **hard**: an ongoing notification that re-sounds (Notification level) or a full-screen, continuously-ringing Alarm, until "Done"       |

## Model: device-scheduled + server backup

- **Server is the source of truth.** `apps/api` materializes `ReminderOccurrence`
  rows from each reminder's schedule (timezone-correct, `lib/schedule-expand.ts`)
  and fires due ones (tick loop), broadcasting over `/ws` and via FCM.
  An assigned reminder is owned and scheduled for its assignee alone, using that
  account's timezone. Its creator receives status updates but no device alarm.
  Shared reminders keep the owner's schedule and firing instants; each person's
  own devices display those instants in their local timezone.
- **The device schedules its own alarms.** `GET /api/sync/occurrences` returns the
  exact alarms to arm: the server expands each occurrence into a main fire plus, if
  escalation is pending, an escalation alarm (`apps/api/src/lib/device-alarms.ts`),
  so the occurrence→alarm transform lives in exactly one place. The JS bridge
  (`apps/web/src/native/`, bundled into the web app and started after sign-in by
  `useAuth`) arms those on-device exact alarms, filling in the tone: the reminder's
  own where it has one (the server sends it as `sound`/`nagSound`), this device's
  setting otherwise. Reminders fire **even offline** and even if the server is
  unreachable.
- **The device keeps its own schedule fresh, autonomously.** Refreshes come from
  three places: **live on every WS event** (`reminder.changed` / `occurrence.*`) and
  on app resume (foreground); reboots re-schedule via `BOOT_COMPLETED`; and (the
  backstop that needs neither the WebView nor a push) a **WorkManager
  `SyncWorker`** (`apps/mobile/android-plugin/SyncWorker.kt`) that re-pulls and
  re-arms on a ~15-minute cadence and whenever connectivity returns, **and
  immediately when a `sync` push arrives** (`FcmService` kicks off
  `SyncWorker.syncNow`, so a reminder created/edited/deleted on the web reaches a
  closed device in seconds, not the next cycle). It runs with the app fully closed
  and calls the same sync endpoint in Kotlin. **Auth is the subtle part:** the
  worker's process has no WebView, so `CookieManager.getCookie()` returns null there;
  it cannot read the (HttpOnly) session cookie itself. Instead the WebView
  captures the cookie in its own process and mirrors it (with the API origin + chosen
  sound URIs) into native storage on each foreground sync
  (`AlarmPlugin.setSyncConfig` → `AlarmStore`); `SyncClient` presents that stored
  cookie. (Reading `CookieManager` directly from the worker was the original bug:
  the pull silently 401'd every time, so a closed device never saw web edits.)
  An empty cookie read keeps the stored cookie only for the same API origin
  (`SessionMirror`), and `cancelAll`, which the page calls on sign-out or an account
  change, clears the mirrored cookie, origin and account, so a signed-out device stops
  polling, never presents a revoked session, and ignores pushes that would show
  something (`PushAccountGate`). It also takes every reminder row out of the
  shade, including standalone rows left by a dead process, which a cold service never
  knew about (`cancelOrphanedReminderRows`). A full
  resync also **reconciles the posted notifications** against the server's set:
  `scheduleAll` drops any live notification whose occurrence is no longer returned
  (`AlarmService.cancelMissing`), and `ensureNags` re-posts (silently) any nag that's
  missing OR whose title/body drifted from the freshly-synced store, judged against
  the OS's actual posted notifications, so a rename lands even when the sync ran in a
  fresh process with no in-memory state (`refreshActive` still handles a live one). Ack/snooze/delete elsewhere
  broadcast `dismiss`, which the bridge turns into a native cancel so a
  cleared/deleted reminder's alarm stops on every device; native acks/snoozes/
  silences taken while the WebView was dead are drained to the server by the worker
  too. This is how a device catches up on dismisses/edits it missed while closed,
  e.g. an occurrence acked/deleted on another device, or a reminder renamed, so it
  can't show a stale or duplicate nag.
- **Server push is insurance, not a trigger.** On-device alarms fire the reminder;
  push only lets a change reach a closed device _sooner_ than the next periodic
  sync, plus covers cross-device delivery. A total push outage therefore only
  staggers freshness by up to the sync interval: it never stops an alarm from
  firing. (This is deliberate: a silent FCM auth failure once left push 100% dead,
  and because the periodic worker did not yet exist, closed devices went dark until
  reopened. The worker removes that dependency.)

## Native alarm plugin (`apps/mobile/android-plugin`, Kotlin)

A custom Capacitor plugin provides what `@capacitor/local-notifications` cannot.
The Kotlin sources live in `apps/mobile/android-plugin` and are wired into the
generated Android project by `apps/mobile/scripts/setup-android.mjs`; the JS that
drives them lives in `apps/web/src/native`.

- `AlarmManager.setExactAndAllowWhileIdle` for exact, Doze-surviving alarms.
- On fire, a **foreground service** posts an ongoing notification and, by
  persistence level:
  - **Notification (`PERSISTENT`)**: plays the chosen notification sound once;
    optionally nags every N minutes (`soundIntervalSeconds`). A nag is a _fresh
    appearance_, not a sound over a static row: it re-stamps its post time so it
    rises back to the top of the shade, and re-alerts (a heads-up peek) like a new
    notification would. Sound alone is missable, and on a muted phone it is nothing
    at all. Only real nags do this: the keep-alive and other bookkeeping re-posts
    below stay silent and non-alerting (`setOnlyAlertOnce`), or every resync would
    pop a banner for something that hasn't changed.

    **Follow-ups are AlarmManager wake-ups (`NagWakeups`), not in-process timers.**
    They used to be `Handler` callbacks, which count uptime; uptime stops in deep
    sleep, so a follow-up due with the screen off waited for whatever woke the phone
    next. Measured on a Pixel 9 Pro (Android 16, on battery): a 60-second nag due
    with the screen off arrived 5 minutes 13 seconds late, and the four in between
    never came. With wake-ups, the same phone delivered every follow-up within a
    second of schedule for ten minutes, including those due with the screen off,
    and the follow-up after a killed process arrived on time through the restore
    path below. Now each follow-up is one exact allow-while-idle alarm per occurrence
    (keyed by the occurrence, so rescheduling replaces it) carrying a generation
    number, so a wake-up already in flight when the interval is edited or the nag is
    cleared is ignored instead of nagging early (`NotificationNagLoop`). The
    wake-up also outlives the process: in a fresh process `AlarmService.deliverNag`
    rebuilds the occurrence from `AlarmStore` (the authority, since Done, remote
    dismiss and resync remove the entry and snooze moves it into the future), re-posts
    it quietly, nags, and resumes the schedule. Before, a process death ended the
    follow-ups for good.

    In deep idle Android allows each app 72 allow-while-idle alarms an hour, and a
    first fire draws on the same allowance, so follow-ups could otherwise delay a new
    reminder's first fire (the interval can be as short as 5 seconds). While the
    device is in deep idle, follow-up wake-ups are spaced at least 90 seconds apart
    across all reminders (`NagIdleSpacing`), capping them at 40 an hour.

    Awake, follow-ups that would land together are kept a second apart
    (`NagBurstSpacing`, unit tested). Android drops an app's notification updates
    beyond about five a second ("Package enqueue rate is ... Shedding"), and each
    follow-up is several posts (the foreground re-bind, the row, a stack move's
    cancel and re-post), so twelve reminders sharing a fire time and interval lost
    updates on every round (issue #36; reproduced on a Pixel 5, Android 17, December
    6, 2026). A group summary is re-posted only when its count, wording, look or
    channel changes (`summaryShown`), and two seconds after a change `checkSummaries`
    re-posts one whose update Android shed, which otherwise left a stale count (seen
    as "6 active reminders" with twelve in the stack). With both, the same twelve
    followed up for three rounds without a single shed update. The cost is that many
    reminders on a very short interval (5 seconds) follow up about a second apart each,
    so their effective interval stretches to roughly one second per reminder.

    Two more guards cover the paths that cancel a row and post it again: a channel or
    stack move (`cancelForRepost`, `repostOnChannel`, `refreshActive`) and a restyle
    (`restyleActive`, on a prominence change). A re-post shed after its
    cancel would leave the row gone, so each of these schedules one keep-alive pass
    (`ensureNags`) 2.5 seconds later (`scheduleShadeCheck`), which quietly re-posts
    whatever the shade is missing; the pass never schedules itself. And `clearAll`
    leaves a group summary in place while the shade still shows rows under it, other
    than the ones it is cancelling (`cancelSummaryIfChildless`): cancelling a summary
    takes its children with it, which emptied a stack after a restart in which the
    new process tracked none of its rows. On the Pixel 5, three restyles of twelve
    stacked rows lost none and shed nothing, so the keep-alive guard is verified in
    code and by the existing keep-alive behaviour rather than by a reproduced loss.

    **Every `startForeground` goes through `startForegroundOrPost`.** Android 12+
    refuses `startForeground` while the app is in the background unless it follows a
    `startForegroundService` (a fire, a nag wake-up, a notification action). Several
    paths run outside that window, most visibly the call-audio callback, whose restyle
    drops foreground and takes it back to move a notification's channel. The refusal
    was an uncaught `ForegroundServiceStartNotAllowedException` that killed the
    process, ringing alarm included, and the redelivered intent then crashed the new
    process too (seen on a Pixel 9 Pro when the audio mode changed; reproduced on the
    emulator through a background restyle). Now a refusal posts the notification
    normally (the placeholder is never posted on its own), and the next
    `startForegroundService` entry, such as a nag wake-up, rebinds foreground.

    **Every start from `AlarmService`'s companion goes through `AlarmService.deliver`.** The same refusal hits the _start_ itself: a background resync (the page's sync while the app is backgrounded, or `SyncWorker`) calls `ensureNags`, whose foreground start Android 12+ refuses unless an exemption applies, and a plain start is refused on Android 8+ while the app has no foreground service. Uncaught, that killed the app whenever a sync arrived in the background with soft nags showing, for anyone who had not allowed unrestricted battery use (reproduced on a Pixel 5, Android 17). `deliver` now logs and skips a refused start. `ensureNags` sends a live service a plain start, which is allowed while it holds the foreground, and only a cold service a foreground start. A skipped keep-alive pass delays the restore but loses nothing: the next allowed start (opening the app, an exact alarm, a high-priority push) re-runs it from `AlarmStore`. Notification taps and alarm broadcasts are exempt, so user actions are not expected to be refused. `AlarmReceiver` and `FcmService` still start the service directly: their exact-alarm, notification-action and high-priority-push triggers are exempt, and `FcmService` also catches a refusal. The swipe re-show is a delete intent, which is not confirmed to be exempt; it is unchanged and untested here.

  - **Alarm (`ALARM`)**: full-screen intent + **continuously looping** the chosen
    alarm sound + vibration (no interval; it's relentless). Like the system clock's
    alarm, the full-screen `AlarmActivity` is kept on screen whether locked or not:
    the full-screen intent covers the screen-off / lock-screen case, and when the
    device is unlocked and in use (where Android would otherwise only show a
    heads-up banner that collapses after a few seconds) the service launches the
    activity itself. If notifications are disabled outright (`POST_NOTIFICATIONS`
    denied) there is no shade surface at all, so the service force-launches the
    full-screen activity unconditionally: an alarm must never ring with nothing
    visible to identify or stop it. When that launch is impossible too (Android 15+
    without "display over other apps", Persistent not on screen), the alarm waits
    silently in the deferred-alarm queue instead of ringing; `AlarmPlugin`'s resume
    releases it when the app is opened, and `AlarmActivity.onStop` puts it back to
    waiting if the user leaves the alarm screen unanswered (`AlarmWait`, unit tested). The alarm notification's body tap opens that same control
    surface (not the app), and `Back` on it is inert; only Done/Snooze leave.
    Because that surface is a separate window from the shade notification, the
    service sends a `ca.persistent.app.ALARM_ACTIVITY_DISMISS` broadcast whenever an
    occurrence is silenced, acked, snoozed or cleared from _any_ surface (this one's
    own buttons, the shade action, another device, the car), so a handled alarm can't
    linger on screen as a stale second alert. That broadcast drops the occurrence from
    the surface's queue rather than closing the surface outright; see "The full-screen
    surface is a queue, not a screen" below.
  - **Calls defer intrusive alerts.** While Android reports ringing, phone-call,
    voice/video-call, screening or redirected communication audio, alarms wait on a
    silent, low-importance channel with their usual actions, and soft nags keep their
    own channel and place but play no sound or vibration, and post without a banner.
    No alarm sound, vibration, heads-up banner or automatic full-screen activity
    interrupts the call. An already-ringing alarm pauses and closes its surface when a call starts.
    When communication ends, every still-pending alarm resumes its normal sound and
    surface; Done, Snooze, De-escalate or remote dismissal prevents that alarm from
    resuming. A soft nag that first fired or nagged during the call gets its held-back
    banner when the call ends; every other reminder is left as it was. If the process
    dies during the call, the new process does not track the reminders still showing,
    so at call end (and on every later pass) `ensureNags` also re-posts any untracked
    notification left on the call channel, quietly, instead of leaving it in
    the shade's silent section for good. Full deferred specs are persisted separately so an offline escalation
    survives process death without falling back to its pre-escalation base entry.
    Recovery runs on service restart and the background worker's existing cadence.
    Android 12+ supplies audio-mode callbacks; older versions check once per second
    while the foreground alarm service is alive. No phone permission is needed.
    Calls in apps that do not report communication audio mode cannot be detected.
    If notification permission is denied, the alarm still waits quietly until the
    call ends, but Android cannot show its waiting notification; without "display
    over other apps" as well, it keeps waiting after the call until the app is opened.
  - Swiping a notification away **re-posts all active ones** (delete-intent) so
    they can't be casually dismissed (even when several are swiped together); only
    Done/Snooze clear them.
  - **Silent keep-alive (survives process death).** A soft nag's notification is
    held by the foreground service, so if the OS kills that service/process
    (swipe-from-recents, memory pressure, an app update, or an FGS timeout) its
    notification is removed, and a one-shot's alarm has already fired, so nothing
    re-posts it. `AlarmService.ensureNags` closes that gap: it re-posts any overdue
    soft nag whose notification isn't showing, **silently** (no re-sound), from the
    persisted `AlarmStore`, so a nag stays until Done. "Isn't showing" is judged
    against the OS's actual posted notifications (`activeNotifications`), not the
    app's in-memory state: Android can drop a notification without telling the app,
    and trusting memory would skip the re-post forever. It runs on every resync and,
    critically, on the background `SyncWorker` cadence (~15 min) and offline, since it
    reads the local store. **It skips anything currently ringing as an escalation**
    (`active[id]?.alarm != true`): an escalation fires as a separate `::esc` alarm but
    upgrades the _base_ occurrence in place, and `AlarmReceiver` consumes only the
    `::esc` store entry, so the base entry left behind still says `alarm = false` and
    is stale about exactly what this pass asks. Re-posting from it demoted a **ringing**
    alarm to a soft nag: out of `alarmIds`/`ringingSpecs` (closing the full-screen
    surface, and `screenReceiver` would not raise it again) and off the alarm channel,
    while `MediaPlayer` kept looping, since a silent re-assert returns before the sound
    block. A resync papers over it once the server flips the occurrence to `ESCALATED`,
    but **offline that correction never comes**, and offline is what the on-device
    escalation exists for, with this pass still running on the ~15-minute worker
    cadence. The live state decides, not the store. Because re-asserting is silent, `scheduleAll` no longer
    re-fires a past-due soft occurrence (which would re-sound on every resync); only
    a past-due **alarm/escalation** still re-fires, because those must ring, not
    appear quietly. (Genuine on-time fires still sound: they ring from the alarm
    armed ahead of their scheduled time.)
  - Each occurrence gets its **own notification id**, so multiple due reminders
    show at once (the foreground service rebinds to a remaining one as they clear).
  - **The full-screen surface is a queue, not a screen.** Occurrences are independent
    (`notification-behavior.md` §4), so several can ring at once, and `AlarmActivity`
    pages through all of them: swipe between them, a `REMINDER 2 OF 3` kicker plus a
    dot row says which of how many, and dealing with one advances to the next instead
    of leaving the rest with no surface. It was a single-occurrence screen launched
    with `FLAG_ACTIVITY_CLEAR_TASK`, which meant a second alarm **destroyed** the
    first's surface, and the unconditional `finish()` after Done or Snooze left any
    remaining alarm ringing with nothing on screen: findable only by hunting for its
    notification. Three things make the queue work:
    - Both launch sites (the service's direct `presentAlarmSurface` and the
      notification's full-screen `PendingIntent`) dropped `CLEAR_TASK`, so a
      `singleInstance` activity that is already up receives `onNewIntent` instead of
      being torn down and rebuilt. **The `onNewIntent` override is load-bearing**:
      without it that intent lands on an activity that ignores it, and the surface
      would sit there showing the previous alarm while the new one rang unseen.
    - The queue is read from `AlarmService.ringingAlarms()`, a process-global snapshot
      of the ringing specs kept in step wherever `alarmIds` is written. `alarmIds`
      alone can't answer it: a page needs a title, a body and whether De-escalate
      applies. Order is **oldest-ringing-first and never reshuffles**, deliberately
      unlike the shade and the in-app lists where newest sits on top (§4a): those are
      scanned, this is worked through, and a queue that reorders under the user's
      thumb loses their place.
    - `ACTION_DISMISS` now **drops that occurrence's page** rather than finishing the
      activity; only an empty queue finishes it. That single change is what makes
      "deal with one, get the next" work for every route at once: this surface's own
      buttons, the shade action, another device, the car.
      A new alarm **always** pages itself into view, including mid-confirm. That is
      safe because `confirming` is per-occurrence and the arriving page renders
      un-armed, so a tap already on its way lands on that page's _Done_, which only
      arms: it can never become an acknowledgement of either reminder. Refusing to
      move was tried and is worse: `willPresentAlarmSurface` suppresses both the
      heads-up banner _and_ the full-screen intent whenever this surface is expected to
      show the alarm, so an alarm the surface then declined to show would ring with
      almost nothing on screen to identify it. Leaving a page does disarm its confirm.
      Two exceptions to the paging:
    - A **screen-on / unlock re-present** carries `EXTRA_KEEP_PAGE`. It has to name an
      alarm in order to launch at all, but waking the screen is not a request for that
      reminder; without the flag, letting the screen time out while reading page 3
      would silently return the user to page 1.
    - The **intent fallback is cold-start only**. When the service knows of nothing
      ringing (the notification outlived the process that posted it, so a fresh
      process has an empty `ringingSpecs`) `onCreate` builds a one-item queue from the
      launching intent's extras, so tapping a restored alarm's body doesn't open a
      surface that instantly finishes. Reaching for it on a _refresh_ is a trap worth
      naming: the launching intent always names an occurrence, so the queue could
      never empty and the surface could never close; De-escalate would leave a page
      offering De-escalate again, with Back inert and no way out but Home.
  - **Tapping a soft nag's body opens the app's reminder reading dialog**, the
    same dialog used by in-app card taps.
    The content intent **must be a direct `PendingIntent.getActivity` targeting
    `MainActivity`**, never a broadcast to `AlarmReceiver` that then calls
    `startActivity`. That indirection is a **notification trampoline**, which
    Android 12+ (`targetSdk >= 31`) blocks _silently_: the receiver still runs, so
    the nav target is still recorded, but the app never comes forward and the deep
    link only lands the next time the user opens the app by hand. (That was exactly
    the symptom before this was fixed, and it is invisible in logcat unless you
    look for the `Indirect notification activity start (trampoline) ... blocked`
    warning.) Routing is by extra, not URL scheme: `MainActivity` parks the reminder
    id in `PendingNavStore` from `onCreate` (cold start) and `onNewIntent` (warm
    tap, `launchMode=singleTask`), clearing the extra so a later relaunch from
    Recents doesn't replay the navigation; the WebView drains the store because it
    owns the router.
    **The drain is event-driven, not `resume`-driven.** `MainActivity` calls
    `AlarmPlugin.notifyPendingNavigation()` whenever it parks a target, which emits
    a `pendingNavigation` event the WebView listens for. Draining on Capacitor's
    `resume` alone is not enough: pulling the shade down over a _running_ app never
    pauses the activity, so no `resume` follows the tap; the target was stored and
    nothing ever picked it up, and the tap appeared to do nothing at all. `resume`
    and the startup drain remain as backstops for the case where the intent lands
    before the plugin has loaded; `PendingNavStore.consume` is consume-once, so
    draining from several paths is harmless.
    An **alarm's** body tap is different: it opens the full-screen `AlarmActivity`
    control surface, not the app (see above), and that path was never a trampoline.
  - The body is rendered with **`BigTextStyle`**, so a multi-line description shows
    in full when the notification is expanded instead of being ellipsized to one
    line. It applies unconditionally. It used to be skipped while projecting to
    Android Auto, because the car mirror claimed the notification's single style
    slot for `MessagingStyle`; the mirror is a `CarAppExtender` now (see below),
    which extends rather than restyles, so the phone keeps its own body mid-drive.
  - **Snooze** opens a duration picker (`SnoozePickerActivity`) offering presets, a
    custom number + unit, or "until" a specific date + time (converted to minutes
    from now, capped at `MAX_SNOOZE_MINUTES`); the chosen minutes are re-armed
    locally and queued to the server (`PendingSnoozeStore`).
    The picker is `singleInstance`, so a second Snooze while it is up reuses the same
    instance: `onNewIntent` re-targets it at the occurrence the new intent names and
    starts over at the presets. Without it the picker keeps whatever it read in
    `onCreate` and snoozes **the wrong reminder**, leaving the one the user picked
    ringing. That went from impossible to routine when `AlarmActivity` stopped
    finishing itself on the way here (it now has a queue to go back to).
  - **Silence** (escalation alarms only) stops the loud alarm but keeps the
    reminder nagging: it downgrades the on-device alarm to a soft, ongoing
    notification, queues a silence for the server (`PendingSilenceStore`), and the
    occurrence reverts `ESCALATED → FIRED` with re-escalation permanently suppressed
    for that occurrence (`escalationSilencedAt`). It is _not_ a Done; only Done
    (ack) or Snooze clear the nag. Inherent `ALARM`-persistence reminders don't
    show Silence (no softer level to fall back to); the `canSilence` flag on the
    scheduled alarm gates the action.
- **Sounds are user-chosen** (per device): `pickSound` opens the system ringtone
  picker; the chosen URIs are stored in settings and passed through as the
  alarm/notification tone (system default otherwise). The service plays audio
  itself (silent channel) so each tone is honored.
- **A single reminder can override all three** (`Reminder.sounds`, shared
  `reminderSoundsSchema`: `{ notification, nag, alarm }`, each `{ uri, title }` or
  null for "use this device's"). Unlike the device tones this is a _reminder_ field,
  so it syncs, and that is the whole difficulty, because **a tone URI does not
  travel**. `content://media/…` ids are assigned per device and a file picked on one
  phone is absent on another, so a synced URI is a first guess, not an answer. The
  title it was picked under travels with it for exactly that reason.
  `SoundResolver.resolve` is the four-step chain every playback goes through, each
  step likelier to work than the last: the **URI** if this device can open it (asked
  by opening it, since a URI can be well-formed and still refused), a tone with the
  same **title** in the device's own banks (which is what carries a stock tone like
  "Argon" between phones), the **device's own** tone for that kind, then the **system
  default**. The rule it exists to serve: _an alarm must never fail to a silence._
  Losing a chosen tone is cosmetic; losing the sound is the guarantee failing
  quietly. Every fallback logs under `PersistAlarm`, and `startContinuousAlarm` /
  `playNotificationSound` retry the system default if `MediaPlayer` still refuses;
  before this an unreadable URI threw inside `setDataSource`, was swallowed by a bare
  `catch`, and the alarm rang with no sound and no trace at all.
  The override reaches the device on all three paths: the JS bridge and `SyncClient`
  read `sound`/`nagSound` off the server's `DeviceAlarm`, and `FcmService` reads the
  four flat `soundUri`/`soundTitle`/`nagSoundUri`/`nagSoundTitle` strings off the push
  payload. That last one is not optional the way `shadeProminence` is: a fire/escalate
  push only acts when the device has **no** local alarm for the occurrence, so it is
  the device's only chance to learn the tone. A **Silence** is the exception that needs
  no payload: an escalation upgrades the base occurrence in place, so the armed base
  alarm is that firing's pre-escalation form, tones included, and
  `AlarmService.silenceOccurrence` reads the soft tones back out of `AlarmStore`. That
  is also the only thing that could work for the two silences that involve no push at
  all (the shade action and the car screen's De-escalate).
  Web and desktop store and display the choice but cannot honour it (neither has any
  say over what its OS plays) so the editor's copy says "Android only", as
  `shadeProminence` does.
- **Three tones, because a fire and a nag are different events** (see the
  vocabulary in [`notification-behavior.md`](notification-behavior.md)): the
  _notification_ tone plays when an occurrence first fires, the _nag_ tone on each
  re-sound of the `soundIntervalSeconds` loop while it stays unconfirmed, and the
  _alarm_ tone for a ringing alarm. Both are carried per-alarm as `soundUri` and
  `nagSoundUri`; `reNotify` is the only consumer of the latter and falls
  back to `soundUri` when it is empty, so an unset nag tone behaves exactly as
  before. An `ALARM` carries no nag tone at all: it loops one continuous tone, so
  there is no separate follow-up to re-tone. Every path that builds a spec fills
  both: the JS bridge, `SyncClient` (background worker) and `FcmService` (push).
- **With several alarms ringing, the tone follows the newest** (`AlarmService.ringTone`).
  Only one tone can sound at a time, and _which_ one stopped being academic once a
  tone became a per-reminder choice. The newest is the event that just happened (the
  same reason a nag re-stamps its post time to rise back up the shade) and on a clear
  the sound falls back to the newest of what remains. Compared by _tone_, not by
  occurrence, so two alarms sharing one don't restart the loop and put an audible gap
  in a ring that is meant to be relentless. Before this a second alarm simply rode the
  first's tone, and clearing the first left the survivor ringing the _cleared_ alarm's
  tone, because `continuousAlarm` was already true and so nothing re-started it.
- Stops **only** on **Done**, a deliberate **two-tap confirm** on every surface
  (notification, full-screen `AlarmActivity`, and the in-app card) unless this
  person turned the confirmation off for the reminder (`AlarmSpec.confirmDone`,
  read from `AlarmStore` at the tap by `AlarmStore.confirmsDone`, and held to
  `SingleTapDoneGuard`; `notification-behavior.md` §1): the first tap
  swaps the controls to _Confirm done_ / _Not yet_ (the alarm keeps ringing) so an
  accidental pocket tap can't dismiss the nag; the confirm tap cancels the service
  - sound and `POST`s the ack (queued offline via `PendingAckStore` on native).
    **Done never opens the app**: the queued ack is delivered to the server the next
    time the WebView runs (app open / resume / WS event), so another device may keep
    nagging until then.
- A `BOOT_COMPLETED` receiver re-schedules pending alarms from the local mirror.

Permissions: `SCHEDULE_EXACT_ALARM`/`USE_EXACT_ALARM`, `POST_NOTIFICATIONS`,
`FOREGROUND_SERVICE` (+ `_SPECIAL_USE`), `USE_FULL_SCREEN_INTENT`,
`SYSTEM_ALERT_WINDOW`, `WAKE_LOCK`, `RECEIVE_BOOT_COMPLETED`, and
`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`. Several are user grants changed on system
screens: on Android 14+ `USE_FULL_SCREEN_INTENT` is off by default for
non-calling/alarm apps, and without it the escalation only shows a heads-up banner
that collapses instead of the full-screen alarm. `AlarmPermissions.kt` owns both
halves for every such grant: whether it is held (reporting `true` wherever the
grant does not exist or does not matter on that Android version) and opening the
one per-app screen that changes it. See "Asking for alarm permissions" below.
The alarm notification is
`VISIBILITY_PUBLIC` so its content shows on the lock screen (the user can see
which reminder is firing).

### "Display over other apps" is load-bearing from Android 15 on

`SYSTEM_ALERT_WINDOW` is not used to draw an overlay. Holding it is what exempts
the app from Android 15's **background-activity-launch (BAL)** rules.

A full-screen intent only auto-launches `AlarmActivity` when the screen is off or
locked. While the device is _unlocked and in use_, Android shows a collapsing
heads-up banner instead, so `AlarmService.presentAlarmSurface` launches the
activity itself to keep the controls on screen. Under `targetSdk 35` that launch is
refused; a foreground service no longer qualifies on its own:

```
Background activity launch blocked! goo.gle/android-bal
  callingPackage: ca.persistent.app; callingPackageTargetSdk: 35;
  callingUidProcState: FOREGROUND_SERVICE; ... (BAL_BLOCK)
```

The failure is **silent and partial**: alarms still take over the locked screen, so
it only shows up when one fires while the phone is in use: exactly when the user
is least likely to report it as broken. `presentAlarmSurface` therefore checks
`Settings.canDrawOverlays` first and logs (tag `PersistAlarm`) rather than
attempting a launch that will be refused.

The rule did not relax at `targetSdk 36`, and the exemption still holds: a device
pass on API 36 fired an alarm with the app fully backgrounded and got the
full-screen surface with no BAL block at all (`store-assets/play/play-readiness.md` #2a). Treat
this permission as part of the guarantee rather than a nicety, and re-check it on
every target-SDK bump.

**The surface must be recoverable, always.** Locking the phone mid-alarm used to
lose it: the activity is no longer top when the keyguard appears, and a
notification's full-screen intent only fires at post time, so it never came back,
leaving an alarm ringing with no way to stop it short of unlocking and hunting for
the app. `AlarmService` therefore registers a receiver for `ACTION_SCREEN_ON` and
`ACTION_USER_PRESENT` while an alarm is ringing and force-presents the surface on
either, so waking to the lock screen (AlarmActivity sets `showWhenLocked`) or
unlocking both land straight back on Done/Snooze. The activity also holds
`FLAG_KEEP_SCREEN_ON`, so the screen will not time out on its own during an alarm.

When the service raises the surface itself, the shade notification drops to a
no-peek alarm channel (`IMPORTANCE_DEFAULT`) and omits the full-screen intent;
otherwise a heads-up banner pops on top of the very surface it is advertising.
Both alarm channels are silent (the tone comes from `MediaPlayer`), so this
changes prominence only: the alarm still rings and the notification still carries
Done/Snooze for after the user leaves the surface. If the launch throws anyway,
the loud notification is re-posted, because a ringing alarm with neither a surface
nor a banner is the one outcome this service must never produce.

`AlarmPlugin.alarmReadiness()` reports notifications / exact-alarm / full-screen /
**overlay** / battery; `AlarmPermissionsBanner` (web) renders a non-dismissible
banner for every gap and re-checks on app resume. Non-dismissible is deliberate:
each of these fails silently, so the only thing that should clear the warning is
actually granting it. The banner is red while any gap can hide, delay or collapse
an alarm, and a softer warning when only the battery exemption is missing: exact
allow-while-idle alarms still fire through Doze without it, so that gap costs
background re-sync and resistance to OEM battery managers, not the alarm itself. If `POST_NOTIFICATIONS` is denied, the native
force-launch above is the last-resort backstop, not a substitute for the grant; with
the overlay grant missing as well, an alarm cannot ring at all until the app is opened.

### Asking for alarm permissions

**Nothing leaves the app without an explanation first.** Every request goes
through the permission guide (`apps/web/src/native/permissions/`): a dialog that
explains one grant (why Persistent needs it, and what to choose on the screen
that comes next), and opens that screen only when the user presses Continue. The
banner's buttons open the same guide for their one grant. The copy for each grant
lives in `alarmGrants.ts`, shared by both.

- **First run walks through what is missing, once.** After sign-in,
  `PermissionOnboarding` opens the guide for every missing grant, waiting for
  startup data and for any other dialog (a notification deep link opens first).
  It reserves the dialog slot (`reserveBackAwareDialog`) the moment it decides, so
  the announcement dialog cannot open in the render before the guide's modal
  registers. Grants whose explanation the user actually saw are remembered per
  device (`guideOffers.ts`), so a later launch opens it again only for a grant this
  device never saw explained. Anything the user put off stays in the banner.
  Nothing in `initNative()` waits on it.
- **One readiness value.** `useAlarmReadiness` is a shared store: one resume
  listener and one bridge read feed the banner, the onboarding and any open guide,
  so they never disagree and a guide can open on its first render.
- **The guide closes through `open`.** `BackAwareModal` (web-app-kit) removes the
  history entry it pushed whether a dialog closes through `open` or unmounts; the
  app's own copy once left an unmounted dialog's entry behind, so the next Back did
  nothing, and the guide still closes through `open`.

- **One at a time, and progress comes only from readiness.** A settings screen is
  a separate activity, so the call that opens it returns before the user has done
  anything. The guide therefore advances only on a fresh readiness read (on
  resume, after the notification prompt answers, or on Check again): granted moves
  to the next explanation, still off offers Try again. `permissionGuide.ts` is the
  pure reducer for this, and its tests pin the sequencing.
- **Declining never traps the user.** Not now works in every state. When a device
  has no such screen, `openPermissionSettings` reports `opened: false` instead of
  swallowing the failure, and the guide names the path to find it by hand.
  `opened: false` also means the grant was already on, so the guide re-reads
  readiness before saying the screen could not be opened.
- **Notifications fall back to settings.** Android stops showing the runtime prompt
  after repeated denials, and below Android 13 there is no prompt at all, so once
  the prompt has been tried the guide opens the app's notification settings.
- **Older hosts.** The hosted web bundle reaches installed wrappers before a new
  APK does. A readiness flag the host doesn't send (`battery` before this change)
  counts as unknown, never as missing, and an `UNIMPLEMENTED`
  `openPermissionSettings` falls back to the older per-grant request methods,
  which remain for that reason. Exact alarms have no older route, so the guide
  shows the manual path there.
- **Exact alarms rarely show up.** The app declares `USE_EXACT_ALARM`, which
  Android 13+ grants automatically to alarm apps, so this gap appears mainly on
  Android 12, where the user can revoke `SCHEDULE_EXACT_ALARM`.

## Back behaves like an app, not a browser

The Android client is a WebView, so Capacitor's default Back walks the **WebView's
history**: the trail of every hop the user made. That is wrong for an app: a trail
means the presses needed to leave a screen depend on how you reached it, and after a
few minutes of use Back retraces a long path instead of going up.

`native/useNativeBack.ts` registers a Capacitor `backButton` listener, which
suppresses that default entirely and replaces it with Android's **hierarchy**
model:

1. An open dialog swallows Back and closes (asked via
   `components/backAwareDialogStack.ts`, since `BackAwareModal` tracks dialogs as
   history entries rather than routes).
2. On a detail screen opened from a notification, go **up one level** to the list.
   Saved editor links open a dialog. Help/Privacy/Delete-account and the Settings
   pages (`pages/settings/settingsRoutes.ts`) go back to the Settings index.
3. On a bottom-nav tab other than the first, go to the first tab.
4. On the first tab, leave the app.

The parent is derived from the **path**, not from history (`parentRoute`, covered by
`useNativeBack.test.ts`). This matters most for the notification deep link: it lands
the user on a reminder with no trail behind it at all, and Back still has to go
somewhere sensible. Navigation up uses `replace`, so going up shrinks the stack
rather than extending it.

Web/PWA is deliberately untouched: browser Back stays browser Back there.

## Notification shade prominence

Independently of _how hard_ a reminder nags, the user controls _how prominently_
its notification sits in the Android shade: **visual only; it does not change the
sound** (the service plays the tone itself via MediaPlayer, so channel importance
never gates audio). The native client posts to one of three silent channels:

- `reminders_silent` (legacy id, "Alarms & escalations", `IMPORTANCE_HIGH`,
  bypasses DND): every `alarm`/escalation, always prominent regardless of the
  setting.
- `reminders_normal` ("Reminders", `IMPORTANCE_HIGH`): main shade area, may pop
  up a heads-up banner.
- `reminders_minimized` ("Reminders (minimized)", `IMPORTANCE_LOW`): collapsed
  "silent" section at the bottom of the shade, no pop-up.

**No periodic peek.** An hourly "anti-burial peek" used to lift minimized nags into the main section for a minute, because ungrouped silent notifications collapsed into a stack that previewed only ~2 of them (a fired reminder once sat unseen there for days). It was removed once minimized nags got their own group (below): the collapsed stack now shows its count and leading titles. The peek also overrode an explicit request for quiet every hour, with no new fire behind it, which users read as broken nags. Minimized nags still re-sound on their nag interval, and the app's Current list shows every waiting reminder. `ensureChannels` deletes the retired `reminders_peek` channel from existing installs.

Soft nags are posted with **`setOnlyAlertOnce(true)`** (alarms are exempt: they
must keep alerting). A nag is re-posted constantly for reasons that aren't a fresh
fire (the silent keep-alive, the foreground-service re-assertion on every sync,
style refreshes) and on a `reminders_normal` (`IMPORTANCE_HIGH`) channel each such
re-post would otherwise re-trigger a heads-up banner (and re-buzz a paired Wear
device), so the notification appears to "keep popping up" though nothing new
happened. `alertOnce` suppresses alerting on those updates; the _first_ fire still
alerts (a genuinely new post), and the audible nag is unaffected because the tone
is played via MediaPlayer, not the channel.

`alertOnce` only covers an update to a notification that is still posted, so a soft nag that is re-posted after it is gone is also marked **`setSilent(true)`** (`AlarmService.quietPosted`). Two bookkeeping paths do that: the cancel + re-post that moves channels (an alarm de-escalated during a call, a prominence change, Android Auto disconnecting), and the keep-alive restore after process death. Android treats each as a new notification and used to pop a banner for every waiting reminder; because any app that briefly switches the audio mode (a voice note, a VoIP app) ends a "call", users saw reminders popping up at random while using the phone. `setSilent` works through the group alert behaviour (`GROUP_ALERT_SUMMARY` on the child, androidx core 1.12), which SystemUI reads to suppress the heads-up. The quiet state sticks to that notification until a genuine alert clears it, because an ordinary re-post milliseconds later (the foreground re-bind after the keep-alive) reaches SystemUI merged with the silent one as a single new, alerting notification. It is set only for a notification known to be absent, because a silent update to one on screen can take down its banner, and never applies to alarms, because it also blocks the full-screen intent. Exceptions that still alert: a soft nag whose banner a call held back (`heldByCall`) gets it when the call ends, and a keep-alive restore of a reminder this phone never showed (`AlarmStore.wasShown`) is its first appearance and keeps its banner. A post mirrored to Android Auto keeps its previous behaviour. Observed on a Pixel 5 (Android 17, 2026-12-03): the previous build popped every waiting reminder when a 4-second call-mode switch ended; this build re-posted them silently with no banner, restored them silently after the process was killed, and gave only the reminder that fired during a held call its banner when the call ended. A swiped-away reminder last posted quietly also comes back without a banner (by design; not exercised on the device).

**Notification stacks** (`groupFor`) separate what just came due from what is standing. A scheduled firing and any alarm (inherent or escalated) are posted **ungrouped**, each on its own row, so a reminder that just came due is not buried in a stack of standing ones. Unscheduled reminders (schedule kind `none`, flagged `unscheduled` on the device alarm and the fire push) stack under one **notification group** + a summary titled "Unscheduled" (`updateGroupSummary`). Whether a reminder is unscheduled is read from the reminder as it is now, like the web's `isUnscheduledFiring`, so after a schedule is removed its leftover firings join the stack. Android bundles an app's loose notifications into a system stack of its own: on a Pixel 5 (Android 17, 2026-12-03) three scheduled firings went straight into one, while a lone scheduled firing kept its own row. The scheduled stack still sits apart from the Unscheduled one, which is the point of the split; the system stack is titled with the app name, as is ours, so the summary title is not shown on that version. A notification posted with `setSilent` and no group lands in the compat library's `"silent"` group, which `postedGroup` reads as ungrouped. Older versions stacked every prominent reminder in one group (`LEGACY_GROUP_KEY`, summary 4202). Updating the app cleared all of its notifications on the same device, and the new build re-posted them in their new stacks on launch; for anything left in the old group anyway, `ensureNags` cancels and quietly re-posts any notification left in the wrong stack after an update, then retires that summary once nothing remains in it, and `refreshActive` does the same for a live notification whose reminder gained or lost its schedule. **Nagging is an escalation, not a kind of reminder.** A soft firing with a nag interval starts out in its usual place; its first timed follow-up (`reNotify`) is the missed deadline, so it records the occurrence in `AlarmStore` (`markNagging`) and moves the firing out of the Unscheduled stack onto its own row, on the same post that alerts for the follow-up. From then on the firing wears the nag status-bar icon (`ic_stat_nag`, hand-made beside the generated `ic_stat`) and a header label naming its interval ("Nagging every 5 min", `NativeText.nagging`, with ICU unit words). The icon shows in the status bar; Android 17 draws the app icon on each shade row instead (seen on a Pixel 5), so there the label and the separate row carry the difference. The record is persisted so a firing restored after process death keeps its place. It lasts until Done or a snooze clears the occurrence (`clear`), so a snoozed firing comes back normal and escalates again at its next follow-up. A sync that brings the firing back with a future fire time (a snooze on another device whose dismiss push never arrived) drops the record too (`AlarmStore.replaceAll`). An interval edit keeps it and redraws the label; removing the interval ends it, taking the icon and label away and quietly returning the firing to its stack; adding an interval back later starts it as a normal reminder again. Silencing an escalated alarm that has a nag interval marks it nagging, even if it escalated before its first follow-up. A minimized firing keeps the icon and label but stays in the minimized stack, for the section reason below. Reappearing after a swipe is not a follow-up and does not start it. **Order inside a stack** follows the app's lists (`ShadeOrder`, unit tested; web `compareListFirings` in `lib/firingOrder.ts`): the newest post first, an unscheduled reminder's last edit counting as a fresh appearance, and among firings posted in the same minute the last-edited reminder first. The edit time travels as `editedAtMs` on the device alarm and the fire push, and `refreshActive` re-posts a live firing whose edit time changed so it moves without alerting. Android reads the sort key only inside a group, so ungrouped rows keep Android's own order. The summary is silent
(`GROUP_ALERT_CHILDREN`, so it never steals a child's heads-up/full-screen) and is
posted once two or more share the group, but cancelled only when the group is empty: an app cancelling a summary also cancels its non-foreground children (AOSP `NotificationManagerService`), so cancelling it at one would remove the surviving reminder. The shade shows a one-child group as that child alone. Group membership is decided in one place (`groupFor`) for both the posts and the summary counts, so a reminder changing stacks (starting to nag, escalating to an alarm) cannot strand an empty summary. A call moves only alarms, which are never stacked, so it changes no stack. Minimized notifications get their own group and summary ("N minimized reminders", on the minimized channel), because one group cannot span the main and silent sections. They used to stay ungrouped on the grounds that `IMPORTANCE_LOW` shows no status-bar icon, but that left one silent-section row per reminder, which became unmanageable with many long-lived reminders. Expanding either stack still shows each reminder with its own Done and Snooze, so the one-notification-per-occurrence guarantee (`notification-behavior.md` §4) holds.

The level is chosen per non-alarm notification by `channelFor(spec)`: a reminder's
own `shadeProminence` (`NORMAL`/`MINIMIZED`), or (when `INHERIT`) the **device
default** stored in `AlarmStore` (`SettingsPage` -> `setDefaultShadeProminence` ->
`AlarmService.setDefaultProminence`). `shadeProminence` is a server-side reminder
field for the owner, while each recipient stores their own choice on their
`ReminderShare`. Recipient editor writes never change the owner's choice, and
`/api/sync/occurrences` projects the current participant's choice into device
alarms. Existing grants start with the former shared value at migration; new
grants follow the recipient's device default until changed. Per-person choices
sync across that person's devices; the device default is a per-device localStorage pref
pushed to native on startup and on change.

A notification's channel can't change on an in-place `notify()`, so a prominence
change re-posts the affected live notifications (cancel + re-post, the
foreground-bound one detached first; `postedAt` retained so positions hold and
no sound replays; an edit itself can move a firing within its stack, see Notification stacks):

- **Device default** changed -> `ACTION_RESTYLE` -> `restyleActive` re-posts every
  active notification immediately.
- **Per-reminder** value changed (or the reminder was renamed, its body edited, or
  a checklist item ticked: the body is only the _unticked_ items) ->
  the next resync's `scheduleAll` calls `AlarmService.refreshActiveReminders`
  (`ACTION_REFRESH` -> `refreshActive`), which reloads each active spec from
  `AlarmStore` and re-posts those whose title/body changed (in place) or whose
  channel changed (cancel + re-post). (Without this, an in-place re-post (including
  the swipe-away reshow) would leave a live notification stranded on its old
  channel or showing the pre-edit text.) Nag intervals and notification tones also
  update in the live spec. A changed interval cancels the old follow-up and starts
  a full wait at the new interval when the edit reaches the device, without sounding
  on save. Unchanged intervals keep their deadline across routine syncs; disabling
  the interval cancels follow-ups while leaving the notification present. Local
  escalation and silence state survive this refresh.

### The shade budget

Android refuses an app's notifications past about 50 (`Package has already posted or enqueued 51 notifications`), and a refused post is silent to the app. `ensureNags` judges "missing" against what the OS reports, so before this budget it re-posted every refused nag on each pass, and a backlog of a few hundred overdue firings flooded the main thread until the app stopped responding.

`ShadeBudget` (pure, unit tested in `android-tests/`) caps the soft nags shown: alarms are never capped, and soft nags get 40 less the live alarms (minimum 10), newest first, which leaves room for the placeholder, the three summaries and share-request notifications. The service keeps the rest in `heldBack`, outside `active`, so no path that re-posts from `active` (refresh, restyle, car mirror, nag loops) can show them. Each `ensureNags` pass decides the visible set once, holds back and cancels everything outside it before posting, and rebuilds the overflow summary (`OVERFLOW_SUMMARY_ID`). A genuine fire past the cap holds back the oldest shown nag instead; a quiet restore that does not fit is held back itself. Clearing a shown nag promotes the newest held-back one, quietly (held-back firings are marked shown). Held-back firings stay in `AlarmStore`, so their escalation timers still fire, and an escalation is admitted as an alarm. A fresh process works the budget out from the store before its first pass, so a Done in it still promotes the right nag, and a button on a nag an earlier process posted adopts it from the store (`adoptPosted`) instead of doing nothing. See [notification behavior §4c](notification-behavior.md#4c-a-backlog-larger-than-the-android-shade).

## Android Auto

A fired reminder is invisible while the user is driving with Android Auto (AA), so
the native client **projects nags into the car** with their own Done/Snooze buttons,
and the sideloaded build adds a **templated car screen** listing the whole on-device
set. The phone/Wear keep the full hard-alarm guarantee unchanged.

The two halves divide by _time_, and that division is the point: **notifications are
for what is happening**, the **car screen is for everything else**.

- **AA shows a notification if, and only if, it is extended with `CarAppExtender`**:
  "even if the extender does not override any properties", per the class's own contract.
  An extended notification may carry **up to 2 actions of its own**, which override the
  builder's for the car display only. That is the whole mechanism:
  `CarNotificationProjection` attaches a car title/text, `IMPORTANCE_HIGH`, and
  **Done** + **Snooze**.
- **It is not a messaging surface, and pretending it was cost the Play build.** Until
  2026-09-06 the mirror was a `MessagingStyle` disguise: a fake one-message conversation
  plus invisible `SEMANTIC_ACTION_REPLY`/`SEMANTIC_ACTION_MARK_AS_READ` actions, written
  against the belief that AA surfaces _only_ messaging notifications. It does not. The
  disguise required `<uses name="notification"/>`, whose only meaning to Auto is _this app
  sends and receives short-form messages_, and Play's Auto App Quality review holds an app
  to it: on 2026-08-17 it failed that test ("not able to send outgoing messages / receive
  incoming messages"), with updates rejected until fixed. The descriptor now says
  **`<uses name="template"/>`**, which is what it always should have said.
- **The whole Auto integration is `direct`-flavor only.** Now for one reason rather than
  two: `<uses name="template"/>` and `ReminderCarAppService` are a single claim to be a
  templated car app, and a templated car app must declare one of AA's approved categories,
  none of which a reminder app honestly fits (see the car screen below). So the
  descriptor and the `<meta-data com.google.android.gms.car.application>` that points at
  it live in the `direct` manifest alongside the screen (`setup-android.mjs` copies the
  descriptor into that flavor's `res/`, and deletes any stale copy from `src/main`). The
  Play build has no Auto surface at all. See `store-assets/play/play-readiness.md` #1b.
- **Gated on active projection.** The direct flavor's `CarProjection` first checks that
  this build declares itself to Auto (`declaresAutoApp`, read from the app's own
  manifest), then observes `androidx.car.app`'s `CarConnection`. The Play flavor supplies
  a no-op seam and does not link the AndroidX Car App library. Only while it reports
  `CONNECTION_TYPE_PROJECTION` does `AlarmService.buildNotification`
  attach the extender. The gate matters less than it used to: an extender _adds to_ a
  notification instead of restyling it, so the heavily-tuned phone shade version is now
  identical either way. Under the old mirror, projecting rewrote the phone's own
  notification into a fake conversation and cost it `BigTextStyle` for the whole drive.
- **Projecting is not on its own enough to mirror a nag** (`AlarmService.mirrorsToCar`).
  Connecting used to put _every_ live nag into the car form at once, and each one then
  reached the car as a brand-new arrival, so starting the car replayed the entire
  backlog as a burst of heads-up cards. A nag is mirrored only if it **genuinely alerted since
  projection began**: its first fire, or a follow-up nag (`alertedAt`, stamped in
  `startAlarm` when not silent and in `reNotify`, never by the incidental
  re-posts: keep-alive, swipe-reshow, text/style refresh). Two riders:
  - a **ringing alarm always mirrors**: it is sounding on the phone right now, and it
    is the one thing a driver must not miss;
  - `CONNECT_GRACE_MS` **before** the connect instant counts as after it, because
    `CarConnection` is observed asynchronously and a fire that starts the process while
    already projecting can beat the flag by a second or two.

  Because the answer is derived from timestamps rather than stored, the incidental
  re-posts can't flip it either way. `alertedAt` is in-memory on purpose: a fresh
  process has genuinely alerted for nothing yet, which is the correct answer after a
  cold start (in particular after a silent `ensureNags` restore).

- **Opening the app on the head unit mirrors the whole backlog** (`ACTION_MIRROR_CAR_ALL`
  → `mirrorBacklogToCar`, called from `ReminderCarSession`'s lifecycle `onStart`). This is
  the other half of the rule above, and what makes it liveable: connecting is not a
  request, but opening Persistent in the car is an explicit one, so every unconfirmed nag
  gains its car form then and becomes a card carrying its own Done and Snooze. The ids are
  held in `carRequested`, stamped with `CarProjection.projectingSince`
  so the request **expires with the drive**: a later connection starts quiet again. Hung
  off the session lifecycle rather than screen construction, so a host that pre-warms a
  session without showing it doesn't trip it.
- **The two projection edges are asymmetric.** Connecting fires `ACTION_MIRROR_CAR`
  (`mirrorLiveToCar` → `mirrorEligibleToCar`), which re-posts _only_ what qualifies,
  in place, since the car form never moves a notification between channels.
  Disconnecting fires `ACTION_RESTYLE` (`restyleAll`), which re-posts _everything_,
  because every nag that did gain the car form has to lose it again.
- **Managing from the car is two buttons**, and they are deliberately not the phone's
  three. The extender's action slots are capped at 2, so the car gets **Done** and
  **Snooze**; De-escalate stays on the car _screen_ (§5b), which has room for it.
  - **Car Done acks directly** (`ACTION_CONFIRM`), skipping the phone's two-tap confirm.
    That guard exists for a stray pocket tap, which is not something that happens to a
    dashboard you have to reach for, and `notification-behavior.md` §5b already settled
    that the car earns its deliberateness some way other than making a driver read a
    confirmation. It also avoids stranding a half-armed confirm: nothing times the prompt
    out, so a car-initiated first tap left unfinished would freeze the _phone's_
    notification in its "Tap Confirm done" state.
  - **Car Snooze is a fixed `DEFAULT_SNOOZE_MINUTES`** (`ACTION_SNOOZE` + `EXTRA_MINUTES`),
    not the phone's picker. The phone's Snooze action launches `SnoozePickerActivity`, and
    a notification action that opens phone UI is useless in the car; choosing a duration is
    also not a driving task.
  - Both reuse the existing companion entry points, so a car action reaches the server
    (`PendingAck/SnoozeStore` + `SyncWorker.syncNow`) and re-arms locally with **zero new
    plumbing**; either one cancels the notification, which clears the car card too.
- **Tapping the card body opens the car screen**, not the phone. `carAppPendingIntent`
  wraps a `CarPendingIntent.getCarApp` at this app's own `CarAppService`, which is _looked up_
  through the package manager rather than named, since `ReminderCarAppService` is compiled
  into `direct` only and `AlarmService` is shared. Null in a build without one, so the tap
  degrades to no content intent rather than launching an Activity a head unit cannot show.
- **Alarm audio does not stream to AA.** A continuously-looping alarm tone is not an AA
  capability; in-car an alarm shows as an `IMPORTANCE_HIGH` heads-up card. The real looping
  alarm + full-screen UI still fire on the phone.
- **What was lost with the messaging disguise**: AA's read-aloud and voice reply are
  messaging affordances, so they went with it. That was the trade: buttons a driver can
  see and press, against a hands-free channel. Worth revisiting only if AA ever offers
  read-aloud to non-messaging notifications.

### The car screen (`direct` flavor only)

Current Play and GitHub APKs use the Play flavor and have no Android Auto surface.
The direct flavor remains for legacy installs and local development. The hosted
migration notice explains this loss alongside both supported download choices.

`ReminderCarAppService` is a templated AA app showing the whole on-device set, so the
backlog that connecting no longer announces is still _findable_: read at the driver's
own pace instead of pushed at them all at once.

- **Direct flavor only**, alongside `UpdatePlugin` and for the same kind of reason: a
  templated car app must declare one of AA's approved categories, and a reminder app is
  none of them (navigation / parking / charging / POI / IOT / settings / messaging /
  calling / weather), so shipping it in the Play AAB would risk an Auto review rejection
  on every release. The sideloaded build declares `SETTINGS`, the closest fit of a bad
  set. The **notification** mirror above is part of the same claim and ships with it:
  `<uses name="template"/>` describes this service, so the two cannot be split by flavor
  even though a notification needs no category of its own.
  Sources are listed in `setup-android.mjs`'s `DIRECT_ONLY_KT`; the service is declared
  in `flavor/direct/AndroidManifest.xml`, which also carries the Auto declaration.
  Seeing it needs AA's developer setting "Add new apps to launcher", as any
  sideloaded car app does.
- **Screens**: `ReminderListScreen` (root: "Needs attention" / "Coming up" / "Notes"
  sections, paging behind a "N more reminders" row) →
  `ReminderDetailScreen` (body + Done / Snooze, De-escalate on the action strip when
  `AlarmService.isSilenceable`) → `CarSnoozeScreen` (fixed durations; typing a number
  is not a driving task). Three screens deep, inside AA's five-step task limit. This
  is also where **De-escalate** lives, since the notification's two action slots go to
  Done and Snooze.
- **Done sits one screen in from the list.** The phone's shade action wants a second
  confirming tap because a notification can be brushed in a pocket; reaching a
  reminder's own screen is that same guard by another route (two intentional taps)
  without repeating the confirm dance on a surface where reading costs road attention.
  Actions appear only for a firing that has actually happened, matching the
  notification surface.
- **Data**: `CarReminders` reads three local sources, so the list works offline and with
  the WebView dead exactly as the alarms do; no car fetch and no car endpoint:
  `AlarmStore` (everything due plus the server's 48-hour window), `AlarmService`'s live
  sets (showing / ringing / silenceable), and `AgendaStore`. `::esc` twins are folded away
  (an escalation upgrades the base occurrence in place). Acting routes through the same
  `AlarmService` companion entry points the notification actions use, so a car Done
  reaches the server and re-arms locally with no separate path.
- **The agenda is what the device may _show_, as against what it arms.** The armed set is
  narrow by necessity (every entry is an exact alarm the OS holds) which makes it the
  wrong answer to "show me my reminders". So `GET /api/sync/occurrences` returns a second,
  read-only array (`agenda`, `deviceAgendaEntrySchema`): seven days of firings plus the
  **notes**, which have no occurrence and so could never have come from the alarm set at
  all. It is stored in its own `AgendaStore`, never `AlarmStore`, and that separation is
  load-bearing: every path that arms an alarm, re-arms after boot or re-posts a nag
  iterates the alarm store, so an agenda entry cannot ring, linger as a notification, or
  be acked into existence. Where both describe one firing the **alarm set wins**: it is
  what the phone is about to do. A note carries no `occurrenceId` at all and is flagged as
  a note, so no surface can offer Done on one; `ReminderDetailScreen` takes it by
  _reminder_ id for the same reason. Both sync paths write it (`SyncClient` natively,
  `AlarmPlugin.setAgenda` from the JS bridge), and `AgendaStore` is shared by both flavors
  even though only `direct` reads it: the writer must not have to know whether a car
  screen was compiled in.
- **Redraw is pushed, not polled**: the direct flavor's `CarListRefresh` sends a
  package-scoped broadcast wherever the set changes: a fire, an ack, a de-escalation,
  or a resync. Each car screen listens for it on its own lifecycle. The call sites are
  shared, but Play supplies a no-op implementation so no car broadcast code ships there.
- **Head units cap list length** (`ConstraintManager.CONTENT_LIMIT_TYPE_LIST`, as low as
  six while driving), so the list **pages**: each screen fills to the cap (one row short
  of it when there is a next page, since the "N more reminders" row costs one) and pushes
  another `ReminderListScreen` at the following offset. It used to truncate with a "+N not
  shown" note in the section header, which is honest but leaves the rest unreachable; a
  count of things you cannot get to is not a list. The row says how many are behind it, so
  a driver can decide whether to look.

Both distributions require Android 7.0 (API 24), matching Play automatic protection's
minimum. The car dependency's minSdk 23 is below this floor and needs no manifest
override. `setup-android.mjs` adds `androidx.car.app:app` as a direct-only dependency
and copies the descriptor and action icons into the direct resource set. `npm run
verify:android` confirms both flavors compile and wire independently.

**Runtime verification needs the Desktop Head Unit (DHU) or a real car**, and the DHU
_does_ run in the development container: an earlier version of this note said it could not. The
binary is x86-64 with no arm64 build, so `sdkmanager` filters it out on this host, but it
runs through the same host qemu binfmt that already runs `aapt2` (`docker/dev/Dockerfile`).
Setup, once per container (not in the image: add it there if this becomes routine):

```sh
sudo apt-get install -y --no-install-recommends libc++1:amd64 libc++abi1:amd64 libasound2t64:amd64
sudo mkdir -p $ANDROID_HOME/extras/google/auto && cd $_
sudo curl -sO https://dl.google.com/android/repository/desktop-head-unit-linux-x64_r02.0.zip
sudo unzip -o -q desktop-head-unit-linux-x64_r02.0.zip && sudo chmod +x desktop-head-unit
```

Then, with the phone on wireless adb (`scripts/dev/adb-discover.py`), Android Auto's
developer menu set to **Start head unit server**, and the phone unlocked:

```sh
adb forward tcp:5277 tcp:5277
LD_LIBRARY_PATH=. ./desktop-head-unit --headless   # console: `screenshot /tmp/car.png`
```

`--headless` needs no display, and the built-in `screenshot` command captures the
projected video, which is what makes the car surface checkable from here at all. Two
caveats: the **`direct`** build must be installed (the Play one declares no Auto surface,
so a correct run would look like a failure), and `mirrorsToCar` only mirrors a nag that
alerts _while_ projecting, so fire a reminder during the session, or open Persistent on
the head unit to pull the backlog in. DHU over wireless adb is undocumented by Google;
it only ever talks to `localhost:5277`, so it should be transport-agnostic, but USB is
the supported path if it misbehaves.

## Native delivery channels

- **FCM (HTTP v1)** backs up native Android's on-device schedule:
  `apps/api/src/lib/delivery/fcm-push.ts`.
- The Windows tray app has no push subscription. Its own `/ws` connection triggers
  a pull of the same server-computed device alarm projection Android consumes, and
  a one-minute recovery refresh catches missed events while the process runs
  (`docs/desktop-architecture.md`). That is why it is only session-bound: nothing
  new reaches it while it is closed or the PC remains asleep.
- The Linux tray host uses the same session-bound device-alarm projection and
  recovery model, presented through freedesktop D-Bus notifications and a local
  alarm audio loop. It owns no offline exact wake schedule. See
  [`linux-desktop-architecture.md`](linux-desktop-architecture.md).
- Browsers receive no notifications. Open web clients stay current over `/ws`.

`dispatchToUser` sends `fire`/`escalate`/`dismiss`/`silence` through FCM, plus
`request` when someone offers the user a share or assignment: an ordinary
dismissible notification on the `persistent_requests` channel
(`RequestNotifier.kt`), never an alarm, whose title the server localizes per
device; older hosts ignore the unknown type. `nudgeNativeSync` sends `sync` on reminder create/update/delete and on a
checklist tick, which rewrites a live notification's body. Explicit Undo done also
nudges native sync: the restored occurrence returns to the same alarm projection,
using its original id and time, with old snoozes/escalations cleared and automatic
alarm escalation silenced for each member. No new native action is required. The test is whether a
device would show or play something different (an armed alarm carries the
reminder's own tones as well as its text): collapsing a checklist's ticked items
(`hide-checked`) is a reminder write that sends no nudge, because the body is
built from the unticked items either way.

On native, FCM is handled by `FcmService` (Kotlin); it subclasses
`@capacitor/push-notifications`' `MessagingService` and is registered in its place
(`setup-android.mjs` merges the manifest service + drops Capacitor's), so it acts on
the **self-contained data payload even when the WebView/bridge is dead**: `dismiss`
clears the nag, `fire`/`escalate` show it, `silence` downgrades it; it then calls
`super()` so the JS bridge still receives the message when alive (token hand-off in
`nativeSync.ts` `initFcm`, plus a resync). A pushed `fire` plays the reminder's own
tone when the payload carries one (`soundUri`/`soundTitle`, resolved through
`SoundResolver`), and the device's chosen tone otherwise (mirrored into native
storage via `AlarmStore.setSyncConfig`); prominence falls back to the device
default either way. The on-device scheduled alarm remains the
full-fidelity primary path, and precisely because of that, a `fire`/
`escalate` push is **suppressed when the occurrence is already handled locally**
(`FcmService.handledLocally`: showing in the service, still armed in `AlarmStore`
as the base alarm or its `::esc` escalation, or with a **pending ack/snooze queued**.
The user already acted here; a Done clears local state instantly while the server
learns of it on the next drain, and a push dispatched inside that gap must not
re-ring a confirmed reminder). Otherwise a device that scheduled the
occurrence locally would double-alert: once with the chosen tone (the exact alarm)
and again with the default tone (the push). The push only acts when the device has
no local alarm for it (web-only, never synced, or a cross-device nudge). As a
belt-and-suspenders backstop for any trigger the `handledLocally` check can't see
(a process killed between the local alarm and the push, a resync re-arm across
death, etc.), `AlarmService` also **debounces the sound per occurrence**: it won't
re-play the same occurrence's tone within four minutes (`AlarmSoundGate`, with the
last sound and its kind persisted in `AlarmStore` so it survives a restart, reset on
ack/snooze). Only a same-kind repeat is dropped: an escalation upgrades the
occurrence from a nag to the ringing alarm under the same id, so an alarm start after
a nag always rings, however soon it follows (a nag after the alarm, as after
De-escalate, stays quiet). An audible alarm start always presents the alarm surface,
even when its tone is debounced, fails or is muted. The notification still
(re)posts; only the near-simultaneous _second sound_ is dropped. The intentional
`soundIntervalSeconds` re-notify loop plays directly and is exempt.

**Native snooze is ordered inside the service.** A snooze (notification action,
full-screen alarm, or snooze picker) sends one `ACTION_SNOOZE_LOCAL` intent;
`snoozeLocal` then (in the service's single-threaded handler) captures the live
spec, tears the alert down (`clear`), and stores + arms the re-fire, in that order.
It must not be split across an async stop: an earlier version called `stopFor()`
(async `startService`) and then armed the re-fire directly, and the trailing
`clear()` cancelled the just-armed alarm and deleted its store entry; every native
snooze silently lost its local re-fire, and the emptied store let a racing server
`fire`/`escalate` push through `handledLocally` as a second, default-tone alarm.
The kept store entry is also what keeps that suppression working during a snooze.
Queued server snoozes (`PendingSnoozeStore`) record when they were picked and drain
as the _remaining_ minutes, so a snooze that sits queued until the next background
sync doesn't slide the user's chosen end time later. Every native Done/Snooze/
De-escalate also enqueues an immediate one-shot sync (`SyncWorker.syncNow`) so the
queued action reaches the server in seconds rather than the periodic cycle: other
devices stop nagging promptly and the ack-vs-escalate-push race window all but
closes. Server-side, the snooze and silence routes only apply to a nagging
occurrence (`FIRED`/`ESCALATED`/`SNOOZED`); a queued action draining after an ack
is a no-op instead of resurrecting a terminal occurrence.

**Both halves are gated and OFF until provisioned:** the server only sends FCM when
`FCM_PROJECT_ID` + `FCM_SERVICE_ACCOUNT_FILE` are set (`isFcmConfigured`), and
`initFcm` only calls `PushNotifications.register()` when the server reports
`fcmEnabled` (registering without `google-services.json` hard-crashes natively). The
generated `app/build.gradle` applies the google-services plugin only when
`google-services.json` is present, so the APK builds fine without it (FCM inert).

**A push registration lasts only as long as the sign-in that made it.** Each
`PushSubscription` records the session that registered it (`sessionId`). Signing out deletes
it with the session's revocation (`revokeSession`), and delivery skips any registration whose
session is revoked or expired (`delivery/subscriptions.ts`), so a signed-out phone stops
receiving the account's reminders. Registering again moves a token to the caller's account
and session; the page re-registers when the token arrives and after a sign-in in the same
page (`registerPushToken`). Rows from before the column have no session and stay deliverable
until their device registers again. On Android a second check covers what the server cannot
see: every FCM payload names its account (`accountId`), the page mirrors the signed-in
account into `AlarmStore` (`setSyncConfig`), and `FcmService` ignores any push that would
show something while the install is signed out or signed in to another account
(`PushAccountGate`). Without it, a phone signed out, or a development build pointed at
another server, kept ringing for an account it was no longer signed in to. `dismiss` and
`silence` always get through: they only take something away.

The iOS app has its own backup through APNs, which wakes it to sync rather than carrying the
alarm ([iOS architecture](ios-architecture.md), Push). APNs delivery follows the same
session rule; the iOS app does not check `accountId` yet.

## Escalation

A reminder may **escalate to an alarm** if unacknowledged: either N minutes
after firing (`escalateAfterMinutes`) or at a specific wall-clock time
(`escalateAtTime`, user-tz aware). The escalation instant is always the first
occurrence of that time **at or after the firing**, rolling to the next day when
the wall-clock time is earlier than the firing (so a 23:45 reminder escalating at
`01:30` rings the next morning, not ~22h before it fires). Both the server sweep
and `/api/sync/occurrences` derive it from the same pure helper
(`lib/escalation.ts`). Escalation always rings an alarm on the user's
own devices and may **also email a contact** (`escalateEmail` +
`escalateEmailMessage`, sent once via `sendCloudflareEmail` on escalation). That
email is the user's covering message (or a default) followed by the reminder's own
body: the same `notificationBody` text every other channel shows, composed by the
pure `escalationEmailText` (`lib/notification-format.ts`). A checklist lists what
was still unticked when it was sent, since an email cannot be revised afterwards.
It **deliberately includes medications** and is deliberately not gated: withholding the dose from the
person nominated to chase a missed dose defeats the escalation. It is plain text,
so multi-line details keep their line breaks. It does **not** apply to
`ALARM`-persistence reminders (they already ring continuously: enforced in the
shared schema).

A fired occurrence is **never** auto-expired: it stays `FIRED` (or `ESCALATED`)
until the user explicitly acknowledges it or deletes the reminder; that is the
persistence guarantee. The `MISSED` status still exists in the model for a
possible future _explicit_ action, but the scheduler never assigns it on its own.

**Each occurrence is independent.** A reminder with several times of day (or one
that repeats) fires, nags, and is confirmed one occurrence at a time. If the 9:00
dose is still unconfirmed when 13:00 fires, both nag as separate notifications,
each with its own Done/Snooze/Silence, each acknowledged on its own; confirming
13:00 never clears 9:00. Every occurrence is keyed by its own occurrence id all
the way down (notification tag, native `notifId`, on-device alarm request code),
so nothing collapses across firings. (An earlier design auto-resolved older
firings to `SUPERSEDED` via `keepNewestForReminder`; that collapse was removed.
`SUPERSEDED` is now legacy-only (never assigned) and any old such rows live in
history, not the active feed.)

The escalation instant is computed once (`escalateAtFor` in `lib/scheduler.ts`)
and used in two places so it fires regardless of connectivity:

- **Server sweep** flips the occurrence to `ESCALATED` and dispatches an alarm
  push: the cross-device / web path.
- **`/api/sync`** returns the same instant as `occurrence.escalateAt`, so the
  native client schedules the escalation as a **second on-device exact alarm**
  (keyed `<occurrenceId>::esc`, looping alarm). This is the path that actually
  fires on Android without FCM and while offline; it's cancelled together with
  the main alarm on ack/dismiss, and a Done on it acks the underlying occurrence.

**A snooze does not un-escalate a firing** (`lib/device-alarms.ts`). Once a firing
has escalated, its main alarm stays an alarm (including the one re-armed for the
end of a snooze) because snoozing an alarm snoozes _the alarm_
(`notification-behavior.md` §3). That is read off `escalatedAt`, never off the
status, which is `SNOOZED` for the duration: reading the status re-armed a soft
notification, and since the escalation instant sits _behind_ the snooze the `::esc`
twin was skipped too, so the ring only came back when the server's 60s sweep pushed
it. A snooze long enough to outlast a still-_pending_ escalation returns ringing for
the same reason: `escalateAt` is anchored to the first fire and never reset by a
snooze. **Silence** is the one thing that ends the ring for good, and it outranks
both. The device's own local snooze (`AlarmService.snoozeLocal`) already kept the
spec's fidelity; this is what stopped the next sync from overwriting it.

## Predictive back is on, and Back is still inert on a ringing alarm

An activity that gets predictive back stops receiving `onBackPressed()` and
`KEYCODE_BACK` entirely. Two back behaviours here were built on exactly those, and both
are load-bearing:

- **Back does nothing on `AlarmActivity`.** That is what stops it dismissing a ringing
  alarm's full-screen surface. Done and Snooze are the only ways out (Home leaves it
  ringing, with the ongoing notification whose tap reopens it).
- **`SnoozePickerActivity`** steps out of the custom-duration view back to the presets,
  rather than closing the picker outright.

Left alone, both would have fallen back to the system default, finish the activity, so
Back would have killed a ringing alarm: the one thing this app must never let a stray
gesture do. Neither activity got the behaviour for free, because both are plain
`android.app.Activity` subclasses with no `OnBackPressedDispatcher` to bridge the old
API to the new one. They register with `OnBackInvokedDispatcher` directly, through
`BackInterception`, which keeps `onBackPressed` for supported API 24 to 32.

**Registering a callback is what swallows the gesture.** `AlarmActivity` registers one
with an empty body for the whole life of the surface, and that is the entire mechanism
by which Back is inert. `SnoozePickerActivity` registers only while its custom view is
up: at the presets it deliberately stays unregistered, so the system finishes the
activity itself and draws the predictive animation an interception would have replaced
with a jump cut.

**The web hierarchy needed no migration.** Capacitor's `@capacitor/app` dispatches
`backButton` from an `OnBackPressedCallback` on the activity's `OnBackPressedDispatcher`
(`AppPlugin.java`), and `MainActivity` is a `BridgeActivity`, so AndroidX bridges it to
the new dispatcher on its own. `apps/web/src/native/useNativeBack.ts` is untouched by
this.

Verified on a device with predictive back enabled: Back inert on the alarm surface for
the key event and both edge gestures, the picker's two levels behaving as before, the
tab hierarchy walking as before, and a background alarm launch with no BAL block
(`store-assets/play/play-readiness.md` #2a).

The manifest carried Android's documented opt-out
(`android:enableOnBackInvokedCallback="false"`) for one release, 0.21.1, so the API
level could move to 36 without the behaviour moving with it. `setup-android.mjs` now
writes `"true"` and rewrites a stale `"false"` in an already-generated project. Do not
set it back without also reverting `BackInterception`: with callbacks registered _and_
the attribute false, `onBackPressed` runs on old devices while nothing consumes the
gesture on API 33+.

## Residual risk

Aggressive OEM battery managers (Xiaomi, Samsung, etc.) can still defer alarms.
We mitigate with exact alarms + foreground service + the battery-exemption
prompt, and document the residual risk to users.
