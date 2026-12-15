# iOS app architecture

Status: started 12 December 2026, not released. Real reminders from a server are armed, nag and can be marked done in the Simulator, with the app closed. AlarmKit is written but has never rung: see "What is proven".

The iOS and iPadOS app is the same Capacitor shell as Android (`apps/mobile`): it loads the hosted web app and adds a native `AlarmPlugin`. The server, the page and the `ScheduledAlarm` contract are shared, so no reminder rules live in Swift. It needs iOS 26, uses the Mac app's bundle ID (`ca.dynamicsolutions.persistent`) and ships only through the App Store.

## The guarantee on iOS

iOS lets no app keep a notification on screen or run when one is dismissed. Two facts shape the design:

- A notification that is swiped away tells the app nothing, and developers report ways of dismissing an AlarmKit alarm that call neither of its intents. So nothing here depends on hearing about a dismissal.
- An app can hold only 64 pending notifications, and iOS drops the rest without saying so.

A repeating notification is the way round the limit: it uses one slot, never runs out and replaces itself on screen. But it cannot be given a future start.

**Every follow-up is therefore armed in advance and cancelled on Done.** `AlarmPlanner` decides what to arm. It is pure and unit tested. `AlarmCenter` makes iOS match the plan.

| Reminder                                      | On iOS                                                                                                                                           |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Alarm, and an escalation to an alarm          | An AlarmKit alarm, which rings through silent mode and Focus. Stop ends that ring; it rings again every 5 minutes, 6 rings ahead                 |
| Alarm, with alarms not allowed                | A notification every 5 minutes                                                                                                                   |
| Notification with a nag interval, not yet due | A time-sensitive notification at each interval, as far ahead as the limit of 64 allows                                                           |
| The same, once due                            | One repeating notification, until Done. The app has to run once after it is due to arm it: on opening, an alert's button or a background refresh |
| Notification without one                      | Shown once; it waits in Notification Center                                                                                                      |
| Done that asks for confirmation               | Opens the reminder in the app, which asks. Otherwise Done works from the alert                                                                   |

Every reminder gets its next alert before any reminder gets a second, so a one-minute nag cannot push out tomorrow's alarm. Ids come from the occurrence and the time it sounds, so a resync neither repeats nor delays an alert, and a reminder snoozed elsewhere loses its old ones. An alarm AlarmKit refuses is armed as a notification.

**This is weaker than Android in one way.** A reminder that comes due while the app never runs has only its armed follow-ups: up to 64 notifications shared by every reminder, or 6 rings. After that it is silent until something runs the app. One alert per reminder is kept on screen each time the app runs; until then a chain leaves one behind for each follow-up.

## Staying in step with the server

- **While the page runs**, it hands over the server's alarms as on Android (`nativeSync.ts`).
- **While it does not**, `AlarmSync` does it: it posts what was done on an alert, then fetches `GET /api/sync/occurrences` and arms the answer. It runs after every Done and Snooze, and when iOS grants a background refresh (asked for every 15 minutes; iOS decides).
- **Before the first unlock after a restart** the alarm file and the session cannot be read. Nothing is armed or cancelled then, because what iOS already holds is right.
- **An action leaves the queue only when the server has it**, and nothing is fetched before that, because the answer would bring the alert back. One that fails is tried once more at once, then at the next background refresh or when the app opens.
- **The session** is the web view's cookie. That cookie store reads as empty when iOS launches the app in the background, so `SessionMirror` keeps a copy in the Keychain, on this device only, and deletes it on sign-out.
- **An alert's button must be answered on the main thread.** With the `async` form of `didReceive`, Swift answers on a background thread and UIKit aborts the app after the work is done, so nothing looks wrong except the crash report. `NotificationActions` uses the completion handlers.
- **A snooze that waits for a connection** is sent as the minutes left of it, so it still ends when it was set to.
- The page gets nothing from `drainPendingAcks` and its siblings on iOS: they make `AlarmSync` deliver the queue, because the page tries each action only once.
- `AlarmSync` syncs and `AlarmCenter` arms one run at a time. Runs that overlapped could let an older plan finish last.

## Push

The server wakes the app through APNs (`apps/api/src/lib/delivery/apns-push.ts`) whenever a reminder fires, changes or is handled elsewhere. It is off until `APNS_KEY_ID` and `APNS_KEY_FILE` are set, and it is a backup: iOS delays silent pushes as it sees fit and never delivers them to an app the person force-quit.

- **A wake carries no content.** The app runs `AlarmSync` and fetches its alarms, so no reminder text passes through Apple, and an alert the device armed itself is never shown twice. A wake just after a reminder comes due also arms its endless repeat.
- **A share or assignment request is a visible alert**, because nothing on the device knows of it. A tap opens Current.
- The app registers its address itself (`AlarmSync.registerForPush`), as `APNS`, or `APNS_SANDBOX` for a build run from Xcode, which uses a separate Apple service. Signing out takes the device off the account first, and forgets that it registered, so the next sign-in registers it again. Registrations also belong to the session that made them, so the server stops pushing to a device whose session has ended ([alarm architecture](alarm-architecture.md#native-delivery-channels)).

## What the page does differently

`nativePlatform()` in `alarmBridge.ts` tells the two apps apart. On iOS the page:

- offers Sign in with Apple through the system sheet (`AppleSignInPlugin`) and email codes. Google and passkeys stay hidden until their plugins exist, because neither works in the web view;
- asks for two permissions, notifications and alarms, in iOS's words. iOS asks once ever, then the guide opens Settings;
- leaves out tones, the shade, Android downloads and the promotion of other apps;
- does not register for push through Capacitor's plugin, whose token the server would store as an Android one; the app does it natively.

## Layout

- `apps/mobile/ios-plugin/`: the Swift sources. `apps/mobile/ios-tests/`: their tests.
- `apps/mobile/ios/`: generated and git-ignored, like `android/`. `npm run prepare:ios` creates it, and `scripts/setup-ios.mjs` adds our sources, identity and settings.
- Native words come from the shared catalogs: `setup-ios.mjs` copies the keys `NativeText.swift` uses, and the permission text, in all seven languages. It also writes the shell's third-party notices, and stops if a package's licence is not MIT.
- `Appearance.swift` keeps the page's theme, so the status bar, the space behind the page and an alarm's colour match it.
- The app icon is drawn from `assets/brand/icon-maskable.svg` by the same script.
- `npm run test:ios` runs the unit tests on an iPhone Simulator (`PERSISTENT_IOS_SIMULATOR` picks another). CI runs them only when it is started by hand, so run them on a Mac after changing the iOS code.
- `PERSISTENT_IOS_DEV_URL=http://localhost:<web port>` before `sync:ios` points the app at a local server.
- `AlarmRehearsal.swift` (debug builds only) arms a synthetic reminder: `simctl launch <device> ca.dynamicsolutions.persistent -rehearse alarm|done|nag -seconds 30`.

## What is proven

On the iPhone 17 and iPad Pro 11-inch Simulators, iOS 27.2, 12 December 2026, against a local server:

- A reminder created on another client is armed within seconds, arrives on time with the app closed, and comes back every minute. Once due it stayed at three alerts on screen after six nags, and at one after the app ran.
- Tapping an alert with the app closed opens that reminder. After a test of alerts, look for `App-*.ips` in `~/Library/Logs/DiagnosticReports`.
- Alert buttons are in the app's language, and the status bar follows a dark theme on a light device.
- Done (iPad) and Snooze (iPhone) on the alert, with the app not running, reach the server within seconds. Done clears the follow-ups; Snooze arms the new time. On a Simulator too busy to connect, the action stayed queued and went out when the app next opened.
- The permission guide, banner and sign-in screen show iOS wording. With alarms refused, an alarm reminder is armed as notifications.
- Apple's sign-in prompt opens. **Not proven: a completed sign-in**, which needs an Apple Account on the device.
- **Not proven: AlarmKit ringing.** The iOS 27.2 Simulator refuses the permission for every request, because its alarm service lacks the entitlement to show the prompt (`CFUserNotification authorization failure: mobiletimerd`). It needs a real device.
- Apple gives the Simulator a real sandbox push address, and the app registers it. A woken, suspended app arms a reminder added elsewhere and drops one deleted elsewhere. A share request shows and opens Current.
- With the real APNs key, Apple's sandbox accepts both kinds of push and the Simulator receives them within a second. A share request appears.
- **Not proven: a silent push waking the app on a device.** iOS drops them in a Simulator ("Content-available push notifications are only supported on-device"). The handler was tested by calling it from the older fetch call that `simctl push` makes instead.
- **Not proven: background refresh**, which no Simulator runs.

## Still to build

1. Check AlarmKit on a real device: ringing in silent mode and Focus, Stop, every way of dismissing it, a restart, and several alarms at once.
2. Google sign-in and passkeys. Passkeys need the associated-domains entitlement and `/.well-known/apple-app-site-association`.
3. Put the APNs key on the server with the deploy that ships this, then check a silent push on a device.
4. Signing and TestFlight, then the listing, which shares the Mac app's App Store record. The App ID needs the Push Notifications capability (it has Sign in with Apple). Changing capabilities can invalidate the Mac app's profile, which uses the same App ID, so do it between Mac releases and renew that profile. The web's Services ID must also be grouped with the App ID for Apple sign-in.
