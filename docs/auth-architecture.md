# Auth architecture

Passwordless, single-user ownership. Adapted (much thinner) from printstream's
auth: no tenancy or service accounts. A database admin grant allows read-only aggregate statistics.

## Sign-up = sign-in (email one-time code)

1. `POST /api/auth/request-code` with an email. We create a hashed, single-use,
   10-minute `EmailCode` and email it via Cloudflare (`lib/email-code.ts`). In
   `DEMO_MODE` (or when email is unconfigured) the cleartext code is returned in
   the response as `previewCode` so local dev needs no mail infra.
2. `POST /api/auth/verify-code` with email + code (+ the browser's IANA time
   zone). On success we `upsert` the `User` (so first-time = sign-up, with email
   inherently verified) and start a session. No passwords, so no password reset.

Rate limiting: per-email (`lib/email-code.ts`) and per-IP (`lib/rate-limit.ts`)
on code requests; capped verify attempts per code.

## Language preferences

`POST /api/auth/request-code` optionally accepts a supported device `locale` for that verification email without changing the account preference. `PATCH /api/auth/preferences` validates the shared account-preferences schema and updates only the authenticated user's own `emailLanguage` and `confirmDoneDefault` (whether a new reminder starts with the Done confirmation on), whichever the request names; existing accounts default to English and to confirming. Invitation and escalation delivery reads only the exact recipient address's language preference, with English fallback for unknown recipients. It never returns an existence signal or borrows the sender's language. Interface/region choices are per device and available before sign-in. See [localization](localization.md) for the separate contracts.

## Passkeys (WebAuthn)

An alternative to the email code: a signed-in user can register a passkey
(Settings > Account > Passkeys), then sign in with a single biometric/PIN gesture
without an email round-trip. Implemented with `@simplewebauthn/server` + `/browser`
(`lib/webauthn.ts`, routes under `/api/auth/passkey/*`), credentials stored in
the `Passkey` model.

- **Registration** (authenticated): `register/options` → browser
  `startRegistration` → `register/verify` stores the credential's public key.
- **Authentication** (anonymous): discoverable credentials (`residentKey:
required`), so `authenticate/options` → `startAuthentication` →
  `authenticate/verify` looks up the credential, verifies the assertion, and
  starts a normal session — the same cookie as the email flow.
- The in-flight challenge is held in a short HttpOnly cookie
  (`persistent_pk_challenge`), validated on verify.
- **Relying party**: the allowed origins are `CLIENT_ORIGIN`; the RP ID is
  `WEBAUTHN_RP_ID`, or the first origin's hostname when that is unset. Production
  pins it to `persistent.dynamic-solutions.ca`, the original address, because a
  passkey only ever works for the RP ID it was created under. Web origins outside
  that domain (`persistent-reminders.app`) use it through WebAuthn Related Origin
  Requests: the API serves `/.well-known/webauthn` listing them, and Chrome, Edge
  and Safari check it before the ceremony. A browser without support refuses the
  passkey, and the user signs in by email code. The native app's origin is `android:apk-key-hash:<…>` (not
  the https URL), so that origin is also accepted (`ANDROID_APP_ORIGINS` in
  `webauthn.ts`, kept in sync with the cert in `assetlinks.json`). The login UI
  offers passkey first, with email as fallback.

In optional Devkit host mode, `CLIENT_ORIGIN` lists the checkout's configured
origins, with the preferred origin first. The default is the derived `*.localhost`
URL; a machine can add a secondary domain and prefer its remote URL while retaining
localhost for CORS. WebAuthn derives its relying-party id from the first origin
unless `WEBAUTHN_RP_ID` is set.
A passkey registered for another hostname does not become valid merely because a
database snapshot copied its credential row. Sign in by email code when switching
development domains. Remote passkey use requires browser-trusted HTTPS.

Native app: the WebView has no `navigator.credentials`, so the native
`PasskeyPlugin` (androidx.credentials Credential Manager) performs the ceremony —
`passkeyClient.ts` routes to it when `isNative()`, else to the browser API. This
requires a Digital Asset Links file at `/.well-known/assetlinks.json` (served
from `apps/web/public`) listing the app package + cert SHA-256, which authorizes
the app for the RP.

**One entry per flavor, because the two install under different package names.**
Credential Manager matches package _and_ certificate on-device, so a package the
file does not name fails the ceremony before any request reaches the server, and
no server setting can rescue it:

| Flavor                   | Package                          | Signed by                    |
| ------------------------ | -------------------------------- | ---------------------------- |
| `direct` (legacy/local)  | `ca.persistent.app`              | the release keystore         |
| `play` (Play and GitHub) | `ca.dynamicsolutions.persistent` | Google, via Play App Signing |

GitHub distributes the universal APK generated and signed by Google Play, so
both current download sources use the Play package and certificate. Legacy direct
installs keep their own identity. Retain their asset-links entry and allowed
passkey origin while those installations remain supported.

The app is enrolled in Play App Signing, so Play re-signs the bundle and the Play
build's certificate is Google's, not the upload key's. Both entries must be present
here and both origins in `ANDROID_APP_ORIGINS`; `npm run android:origin -- <SHA-256>`
converts a fingerprint to the origin form.

When auditing a Play install, verify the certificate actually used by the device,
not just the upload certificate or the oldest certificate in an APK's signing
history. Play key rotation can make newer Android versions use a different signer.
If that happens, authorize every supported app-signing certificate in this file
and its matching server origin. Never authorize an APK source-stamp certificate;
it identifies distribution, not the app's signing identity.

This was wrong from the moment the Play flavor got its own `applicationId` until
production opened on 2026-09-05: only `ca.persistent.app` was listed, so passkeys
were dead on every Play build while working perfectly on the sideloaded one a
developer tests with. If a flavor, package name or signing key ever changes again,
this file is the thing to change with it.

⚠️ **Do not paste Play Console's Digital Asset Links snippet over this file.** The
App signing page offers one and invites you to merge it, but each package entry
must retain **both** `delegate_permission/common.get_login_creds` and
`delegate_permission/common.handle_all_urls`. Bitwarden's native passkey origin
validator checks `handle_all_urls`, even for credentials: publishing only
`get_login_creds` produces "Passkeys not supported for this app". Keep the
credential relation for other providers too. The app declares no `autoVerify`
intent filter; publishing the additional relation does not itself make it
intercept web URLs.

Verify both relations through Google's Digital Asset Links API using the exact
installed package and app-signing certificate. A successful HTTP response from
our `assetlinks.json` is not enough: Google may still serve an older cached
document. `statements:list` shows which relations its service currently sees,
and `assetlinks:check` tests an individual relation. After deployment, distinguish
a cached negative result from a new credential failure; do not reinstall the app
or change its signing identity to work around that cache. The regression test in
`scripts/dev/android-asset-links.test.ts` protects both distribution entries.

Provider reference: [Bitwarden's origin validator](https://github.com/bitwarden/android/blob/main/app/src/main/kotlin/com/x8bit/bitwarden/data/credentials/manager/OriginManagerImpl.kt).

## Sign in with Google

Optional third method (enabled when `GOOGLE_CLIENT_ID` is set; the client reads
`GET /api/auth/config` to decide whether to show it). The client obtains a Google
**ID token** — web via Google Identity Services, native via the Credential Manager
Google ID option (`GoogleAuthPlugin`) — and posts it to `POST /api/auth/google`,
which verifies it (`google-auth-library`, audience = `GOOGLE_CLIENT_ID`), requires
a verified email, upserts the user **by email** (so it links to the same account
as the email-code / passkey methods), and starts the usual session.

Native requires an Android OAuth client registered for the package + signing
SHA-1; the web client id is passed as the `serverClientId`. This has the same
per-flavor split as passkeys above, and the same failure mode: no matching client,
no sign-in, with nothing server-side to adjust.

| Flavor   | Package                          | SHA-1 to register                                                                                           |
| -------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `direct` | `ca.persistent.app`              | `8D:36:D5:65:2D:7A:AB:4F:C8:E9:33:87:C4:3D:F1:5F:7B:E3:01:15` (release keystore, a.k.a. the **upload key**) |
| `play`   | `ca.dynamicsolutions.persistent` | `AC:47:C4:96:38:A1:0A:00:70:B7:82:E7:AC:B4:E7:CC:1D:D9:5E:23` (Play's **app signing key**)                  |

**The upload key is not the app signing key**, and Play Console's App signing page
lists both, which is how the wrong one gets registered. You sign with the upload
key; Google re-signs with the app signing key; users install what Google signed. A
client bound to the upload key therefore matches the sideloaded build and never a
Play install. As of 2026-09-05 only the `direct` row existed, so native Google
sign-in was unavailable on Play exactly as passkeys were, for the same reason one
layer along.

To check: Google Cloud console → APIs & Services → Credentials → OAuth 2.0 Client
IDs, look for an **Android** client per row above. Play Console → Setup → App
signing is where the Play values come from.

**Register these in the project that owns `GOOGLE_WEB_CLIENT_ID`** (client
`20949993505-…`), because the server verifies the ID token with that client as the
audience. Note this is _not_ the Firebase project: FCM lives in `persistent-7c99a`
(project number `157199800668`) and has both package names registered for push, so
its "add a SHA-1 to the Android app" flow looks like the right shortcut and creates
the client in the wrong project.

## Sign in with Apple

Optional fourth method, offered when all of `APPLE_SIGN_IN_SERVICE_ID`, `APPLE_TEAM_ID`,
`APPLE_SIGN_IN_KEY_ID` and `APPLE_SIGN_IN_KEY_FILE` are set; `GET /api/auth/config`
then reports `apple: { serviceId, redirectUri }`. App Review requires it next to Google
sign-in on the Mac App Store app (guideline 4.8).

The web uses Sign in with Apple JS in popup mode (`components/AppleSignInButton.tsx`),
which returns the **identity token**, a one-time **authorization code** and, on the very
first sign-in only, the person's name. `POST /api/auth/apple` verifies the token against
Apple's published keys (`lib/apple-sign-in.ts`: issuer `https://appleid.apple.com`,
audience the Services ID), requires a verified email, and upserts the user **by email**,
exactly as Google does: an Apple ID sharing its real address joins the account already
using it, and one hiding it behind a private-relay address gets an account of its own.

The iOS app shows the system's own sheet instead (`ios-plugin/AppleSignInPlugin.swift`),
and the same endpoint takes its result. Those tokens are issued to the app's bundle ID,
`ca.dynamicsolutions.persistent`, rather than the Services ID, so both audiences are
accepted, and the app's code is exchanged without a Return URL.

The code is exchanged for a **refresh token**, stored on `AppleSignIn` (one row per Apple
`subject` and client, because a token can be revoked only as the client it was issued to)
for one purpose: account deletion revokes it, which App Review requires
of any app that offers Sign in with Apple. Calls to Apple's token and revoke endpoints
authenticate with a five-minute ES256 client secret signed by the Sign in with Apple key.
A refused exchange does not block sign-in; it is logged, and that sign-in has nothing to
revoke. The token is never sent to a client or exported.

The button is offered in the iOS app and where Apple's popup can complete: the browser, and the macOS and
Linux apps, which allow `https://appleid.apple.com` as a sign-in popup beside Google's
origin (`isProviderSignIn`). It is not offered in the Android app or the Windows app,
whose flyout policy allows only Google's origin. Apple returns only to https Return URLs,
so it cannot be exercised against a plain localhost development server.

Apple developer account setup: a **Services ID** (the web identifier) with Sign in with
Apple enabled, its primary App ID `ca.dynamicsolutions.persistent`, the public domain and
the Return URL `<first CLIENT_ORIGIN>/`; and a **Sign in with Apple key** (.p8) for team
`G2YFY823CJ`.

## Sessions

Cookie-backed (`lib/auth-session.ts`). A random secret lives only in the
`persistent_auth` cookie (HttpOnly, SameSite=Lax, Secure on HTTPS); the database
stores its SHA-256 hash. Sessions idle-refresh on a **sliding 7-day** window:
every authenticated request (in-app action, or a notification ack/snooze/sync)
extends expiry to now + 7 days (throttled to ~5 min); a week idle signs out. The
`/ws` upgrade authenticates with the same cookie. The native background
`SyncWorker` (see `docs/alarm-architecture.md`) also authenticates with this
cookie — but its process has no WebView, so it can't read the HttpOnly cookie from
`CookieManager`; the WebView captures it and mirrors it into native storage for the
worker. Its ~15-min syncs then keep the session alive as long as the app is
installed and periodically online.

The **Windows tray app** is the other non-browser caller, when its optional
notifications are on: its `/ws` client, notification recovery sync, and the
ack/snooze/silence actions behind a toast button read the cookie straight out of
the WebView2 profile per call
(`AppFlyout.GetSessionCookieAsync`). Unlike the Android worker it caches nothing
and mirrors nothing — it has a WebView right there — so a refreshed session is
picked up automatically and signing out simply makes its calls fail. Nothing about
the session is written to `settings.json`. The Linux host follows the same profile-authenticated model, with a bounded
main-process bridge and account-generation cleanup. It retains only an in-memory
hash to distinguish a new cookie from an expiry-only refresh; no usable credential
is mirrored. See `linux-desktop-architecture.md`. The separate Windows widget provider
never receives the cookie: the authenticated page sends it only bounded,
display-ready Upcoming strings, and signing out replaces that local snapshot with
an empty state.

`attachUser` middleware resolves the cookie into `request.userId` for every
request; `requireUser` rejects anonymous callers; `requireUserId(request)`
returns the id inside handlers. A record that belongs to one sign-in rather than
the account reads the session with `currentSessionId(request, userId)`.

**Push registrations belong to a session.** A native device's push registration
records the session that made it. Signing out revokes the session and deletes its
registrations in one transaction, and delivery skips registrations whose session is
revoked or expired, so a phone that signed out (or went a week without syncing) is
not sent the account's reminders. See
[alarm architecture](alarm-architecture.md#native-delivery-channels).

## Moving sessions to the public address

The public address moved from `persistent.dynamic-solutions.ca` to `persistent-reminders.app`. A session cookie is host-only, so a session started on the original address is invisible on the new one, but the server accepts a session's secret on either host. Moving a user therefore means getting a session into a cookie on the new address, and every surface does it without asking the user to sign in again.

**The switch.** `MOVE_SESSIONS_TO` (an origin in `CLIENT_ORIGIN`, unset by default) turns the move on. `GET /api/auth/config` reports it as `moveTo`; with it unset nothing moves, which is also how a development checkout behaves. The original address keeps answering in full: the passkey domain, older native builds and old links need it.

**Browser tabs: a one-time handoff.** Browsers never let a page copy a cookie to another site, so the server hands a fresh session over:

1. A signed-in page on the original address navigates the tab to `https://<target>/api/auth/move/start?path=<path>`, carrying the device's preferences in the URL fragment (below).
2. `start` runs only on the target host. It sets a random state in a short `persistent_move` cookie (HttpOnly, Secure, SameSite=Lax, path `/api/auth/move`, two minutes) and redirects to `https://<original>/api/auth/move/issue` with the state's SHA-256 hash, never the state.
3. `issue` runs only on the original host and reads that host's session cookie. When it is valid, it creates a code (32 random bytes, kept in memory as its hash, single use, 60 seconds) bound to the user and the state hash, and redirects to `https://<target>/api/auth/move/complete` with the code. Without a session it redirects there without one.
4. `complete` runs only on the target host. It reads and clears the state cookie, consumes the code, and starts a new session for that user only when the code is unexpired and its bound hash matches the hash of this browser's state. Any failure skips the session and lands on the path signed out, never in a loop.

The new address starts the flow, and the code is bound to a state only that browser holds, so a link or form cannot sign a victim into someone else's account, and a code read from a log is useless without the state. The hosts and the target are fixed by configuration, never by a parameter; `path` must be root-relative (the `navigate.path` rule, and never `/api`). `start` and `issue` are rate-limited per client address, and no code or state is logged. The original session is not revoked: an installed web app in the same browser profile still uses it. Codes live in the API process, which is a single container; a restart between `issue` and `complete` costs that one move, and the page tries again on its next load.

**Which pages move.** `useSessionMove` (`apps/web/src/auth/sessionMove.ts`) runs on the original address only when `moveTo` is set, the page is online and no offline write is queued:

- A browser tab moves through the handoff. A browser that reports no Related Origin support (`PublicKeyCredential.getClientCapabilities().relatedOrigins === false`) stays, because its passkeys would stop working on the new address.
- An installed web app (display mode `standalone`) stays: Chrome's installed-app migration covers only same-site origins. It shows a one-time notice offering to install from the new address.
- A native host is asked to move itself (`moveOrigin`, [host bridge contract](host-bridge-contract.md)). Each host copies its own session cookie to the new address, so nothing crosses the server. An older host ignores the request and stays where it is. On Android the page stops mirroring its origin to the host (`setOriginMoveInProgress` in `native/nativeSync.ts`) from the moment it asks until the host refuses: the host restarts its screen 250 ms after saving the new address, and a sync in that gap used to write the original address back, so every restart loaded the original address and asked to move again, about once a second.

A page in a native host (Android or desktop) also counts the moves it asks for in this origin's `localStorage` (`claimMoveAttempt`), at most three an hour, and stays signed in where it is beyond that, so a move that keeps returning to the original address cannot loop. Storage that cannot record the attempt refuses the move. A browser tab's handoff leaves the original address, so it is not counted.

**Device preferences.** Display, language and sound choices are kept per origin. The moving page encodes its `preference` keys from `lib/deviceStorage.ts` as `#persistent-move=<base64url JSON>`, which never reaches the server. On the new address `applyCarriedPreferences()` runs before the settings provider: it accepts only registered `preference` keys with string values under a size cap, writes a key only when this origin has none, and removes the fragment.

## Offline reopening

A previously signed-in account may reopen its saved personal data offline for up
to seven days after its last successful session check. The separately saved profile
contains only public `SessionUser` fields and the confirmation time, never a session
secret. It permits local display, not server authorization. The persisted query
and mutation cache carries the account id and rejects missing or mismatched owners.

Opening and foregrounding keep reminder pages and dialogs hidden until active
queries finish refreshing. If reconnect replaces an in-flight request to recheck
sharing grants, the startup gate waits for its replacement rather than showing a
refresh failure. Real request failures retain the Retry screen and keep cached
content hidden. Mounted pages and dialog drafts survive the refresh.

Startup checks the server first when connectivity is available. Only a transport
failure or session probe timeout gets one fresh retry before using the saved
profile. The first probe has an eight-second deadline and the retry has a
three-second deadline, bounding the request wait to eleven seconds. Known offline
connections use the saved profile immediately. Connection fallback diagnostics
record only the failure category, without account details or credentials. HTTP
failures and malformed session responses show a retry surface.
A successful signed-out response clears the saved profile, personal data, queued
writes and native alerts. Switching accounts clears the previous account's cache
and queued writes before enabling requests. Explicit sign-out and account deletion
perform the same local cleanup. Browser connection events cannot replay queued
writes until the server confirms the account again.

Offline access cannot discover a session revocation on another device until
reconnection. Shared and creator assignment projections remain unavailable
offline; received firings are filtered out of personal occurrence feeds.

## AI assistants (OAuth and MCP)

An AI assistant reaches an account only through the OAuth 2.1 server and the MCP endpoint at `/mcp`, both described in [agent access](agent-access-architecture.md). The user signs in with any method above on the consent page and approves the assistant; the assistant then holds a bearer token bound to the canonical MCP URL. Bearer tokens authenticate `/mcp` and nothing else: the session resolver never reads them, so no `/api` route accepts one, and `/mcp` never reads the session cookie. Tokens are opaque and stored as SHA-256 hashes like sessions, and Settings > Account lists each connected assistant with Disconnect, which revokes it at once.

## Data isolation

Every account-owned model is user-scoped. A reminder owner may grant another
account access through a `ReminderShare` row. Sharing with an existing account
does not create that row: it creates a `ShareRequest`, which grants nothing. The
recipient sees only the request's title, type and sender (`GET /api/requests`)
and gets an in-app request and a `request` push. Accepting
(`POST /api/requests/share/:reminderId/accept`) locks the reminder, deletes the
request and creates the `ReminderShare`; declining deletes the request. Requests
live in their own table so that no access query keyed on `ReminderShare` can
include a pending recipient. An unknown address gets a
`ReminderInvitation` and a generic email invitation. The grant becomes active
only after sign-in verifies that address, because signing up from the invitation
counts as accepting it; deleting the invitation prevents that claim. Sign-in
claims only invitations, never requests. `ShareRecipient` keeps an owner-scoped list of past addresses for the
sharing picker, including people whose access was later removed. Recipient reads filter
by that row's `recipientId`; action and edit routes require that grant before
touching the owner's reminder or firing. Every current grant permits editing,
checklist changes, completion, and explicit Undo done. Undo locks the canonical
reminder and rechecks the current grant before conditionally restoring the exact
completion timestamp supplied by the actor. An assignment creator has no undo
permission over the assignee's reminder. Completion dismisses the one shared firing
for everyone. Snooze and alarm escalation are per participant.
Every current member can read the sharing roster, including the owner, and invite
additional people directly. The roster shows a request as awaiting a response.
Only the owner or original inviter can remove a member, a pending invitation, or
a request (which withdraws it). Requests count toward the limit of 20 people. Re-adding an existing member does not transfer
inviter authority. Legacy grants with no inviter remain owner-managed. An inviter
who leaves no longer has management access; members they invited retain theirs.
Only the owner deletes the reminder. A recipient may leave from the sharing
dialog, which deletes only their own grant. The firing stays owned by the creator,
but each participant receives their own native alarms. The full editor includes
the reminder's escalation settings, so sharing also discloses those settings.
The recipient's Current, Upcoming, Notes, and History views read active grants;
Settings links to a full Shared with me list. Received data is excluded from the
persisted offline cache so revoked access does not linger on that device. This
includes paused received-targeted writes and received rollback snapshots, with
the same filtering applied before restoring older caches. Membership, checklist
definition, presentation, focused text, full-editor, and progress writes recheck the grant after locking the reminder, so a revoked participant
cannot act through a request that was waiting for the lock.

An assignment has one recipient and is separate from sharing. `ReminderAssignment`
holds a validated draft until the assignee's reminder is created. For an existing
account the assignment is `REQUESTED`: nothing exists for the assignee until they
accept (`POST /api/requests/assignment/:id/accept`), which creates and starts their
reminder; declining sets it `DECLINED` and creates nothing. For an unknown address
it is `PENDING` with a generic invitation, and verified sign-in creates the
assignee-owned reminder. Sign-in claims only `PENDING` assignments. Until it is answered the creator can withdraw either kind (`DELETE /api/assignments/sent/:id`), which deletes the row and its draft. Its creator
can read only an assignment progress projection filtered by `creatorId`, with
firing status and completion times. They cannot read or edit the assignee's
reminder through owner routes. The assignee may edit, complete, snooze, or delete
it; deletion preserves a declined progress record for the creator.

## Account deletion

`DELETE /api/auth/me` permanently deletes the signed-in account. It is
irreversible — there is no soft-delete or restore window — so it is deliberately
harder to trigger than any other action: the caller must echo the account's own
email address in the body (`deleteAccountSchema`), which the server compares
against the authenticated user's stored email. A session cookie alone is not
enough. The web entry point is Settings > Account > Delete account, whose confirm
button stays disabled until the typed address matches.

Apple sign-in tokens are revoked with Apple once the account is gone
(`AppleSignIn`, above); a refusal is logged and does not undo the deletion.

Everything the user owns goes with it. `Session`, `Passkey`, `AppleSignIn`, `Reminder`,
`ReminderOccurrence`, `ReminderShare`, `ShareRequest`, `PushSubscription`, and `AnnouncementView` carry `onDelete: Cascade` on
their `User` relation, so deleting the `User` row removes them atomically.
An assignment creator's progress rows cascade with their account. When an
assignee deletes their account, the creator's progress row remains declined,
with its recipient address removed.

**`EmailCode` is the exception**: it is keyed by email address rather than
`userId` (it has to exist before any user does — it is the sign-up path), so it
has no cascade and is deleted explicitly in the same transaction. Without that,
the address would outlive the account it identified. Independently of any
account, the scheduler deletes each code a day after it expires
(`lib/email-code-retention.ts`), so an address that requested a code but never
signed in is not kept either.

Google Play requires both an in-app deletion path and a publicly reachable URL
describing it; the latter is the privacy policy at `/privacy`, which is routed
ahead of the auth gate so it resolves for a signed-out visitor.

## Account export

`GET /api/auth/me/export` returns the signed-in account's data as a JSON attachment (`AccountExport` in `packages/shared/src/account-export.ts`, built by `apps/api/src/lib/account-export.ts`). Every query is scoped by the authenticated user id, through the same grants as the app: owned rows by `userId`, received shares by `recipientId`, assignments by `creatorId` or `recipientId`. A reminder shared with the user contributes only its title, its owner's address and the user's own alert state. Secrets are never selected: no session hash, passkey credential id or public key, push endpoint, sign-in code, OAuth token or client registration, or admin flag. Connected AI assistants appear by name, scopes and dates.

A full copy of an account is the most valuable thing a stolen session can take, so the endpoint allows three exports per account per hour, far stricter than ordinary reads, and logs each one ("account exported", with the account id only). The response is `Cache-Control: no-store`.

Only a browser saves the file. The web entry point is Settings > Account > Download my data. The Windows app opens `/settings#export` in the default browser through a `target="_blank"` link. The Android app asks its host to (`AlarmPlugin.openInBrowser`, which accepts only the app's own origin, parsed with `java.net.URI`: https, or http on loopback for development, with no user info); an older Android app without that method falls back to naming the page. The Linux app opens the same link in the browser when its host settings report `exportInBrowser` (its host allows exactly `/settings#export` out, from a trusted click); older AppImages name the page instead. No session or token is ever put in a URL: the user signs in to the browser.

## App-store review access

Every sign-in path needs something a reviewer doesn't have: a mailbox to receive
the one-time code, a Google account, or an enrolled passkey. Google Play's "App
access" form expects credentials that just work, and demo mode can't serve —
it returns the code for _every_ address, which is why `demoMode` is hard-disabled
in production (`env.DEMO_MODE && !isProduction`).

So exactly one account may sign in with a fixed code from the environment
(`apps/api/src/lib/review-access.ts`):

- `REVIEW_ACCOUNT_EMAIL` + `REVIEW_ACCOUNT_CODE` — **both** required, otherwise the
  path doesn't exist. Unset everywhere by default, including dev.
- `POST /api/auth/request-code` short-circuits for that address: nothing is issued
  or emailed, and the response is shaped like any other so the account isn't
  externally distinguishable.
- `POST /api/auth/verify-code` accepts the fixed code for that address only, and
  otherwise falls through to the normal `EmailCode` check.
- The code is compared in constant time (`timingSafeEqual`, with a length guard so
  it can't throw) and is never logged.
- `REVIEW_ACCOUNT_CODE` must be ≥12 characters — enforced by the env schema at
  boot, so a weak value fails loudly rather than quietly becoming a shared password.

`verify-code` is also IP rate-limited (20 per 15 min). That matters more here than
elsewhere: unlike an emailed code, the review code never expires, so it is the one
credential worth guessing.

**Operational rules.** Point it at a throwaway account holding demo reminders, never
a real one: a reviewer will sign in and look around.

**The path should be live only while a review is in flight.** Set a fresh code before
each submission, and **clear both vars once the review concludes** rather than
rotating to another long-lived value. The code never expires and its value is typed
into a Play Console form rather than held in a secret store, so between reviews it is
a standing credential on an account nobody is watching. Removing both vars disables
the path entirely with no other effect, so clearing it costs nothing and the next
submission just sets it again.

## Aggregate administration

`User.isAdmin` is false by default. The administrative migration granted it once to the
maintainer's existing account. After that, an account created with a verified address listed
in `ADMIN_EMAILS` (a server setting, comma-separated) starts with the grant. Subsequent
sign-ins never change the grant, so revocation in the database persists, and removing an
address from `ADMIN_EMAILS` revokes nobody. Deleting and recreating a listed account grants
access again. No public profile or account API can
set this field. Operators can grant or revoke it directly in the database:

```sql
UPDATE "User" SET "isAdmin" = true WHERE email = 'another-admin@example.com';
UPDATE "User" SET "isAdmin" = false WHERE email = 'another-admin@example.com';
```

`GET /api/admin/stats?activeDays=30` (also supports `7`) rechecks the authenticated
account's database grant before cross-user aggregates. Anonymous callers receive
401; non-admin accounts receive 403. This is a deliberate exception to personal
query scoping, limited to totals and distinct-user counts. It returns no emails,
reminder content, tokens or individual session identifiers. Responses use
`Cache-Control: no-store`; admin queries are excluded from offline persistence
and removed on loss of server confirmation or the role. The client role only
controls navigation; it never authorizes a server request.

Authenticated service activity, including background sync, defines active users.
The latest session activity per account is used even after logout or expiry.
Active and inactive partition all current accounts using the selected rolling
window; new-account counts use account creation dates. Offline actions appear
only after reconnection. Counts include admin and test accounts and exclude
cascade-deleted data. This is not a permanent event log or a count of people
actively looking at the screen.

The same snapshot includes `userGrowth`, with `growthDays=30`, `90` (default), or
`365`, independently of the active-user window. Each Toronto calendar day has an
aggregate sign-up count and cumulative total, including accounts created before
the selected window. Missing days have zero sign-ups. Today is partial, bounded
by `generatedAt`, independent of the database session's time zone. No individual
creation timestamps or account identities leave the API. The chart, date slider
and daily-count table use this series to compare
total users and daily sign-ups. These are reconstructed counts from retained
accounts: deleting an account removes it from every historical bucket, so they
are not an archive of historical totals or gross sign-ups including deleted users.
Initial account totals and growth data use skeletons. Changing periods retains
the dashboard layout and masks the chart's previous values with skeletons until
the new period arrives, preserving scroll position and the selected chart mode.
Changing the activity window masks only the affected account counts. Retained
snapshots are restricted to the same account; errors, offline state and loss of
the admin role hide the data.

`POST /api/client-usage` validates bounded app/platform/version metadata and
updates only the live session identified by the caller's cookie and user id.
Clients report on confirmed opening/foregrounding without polling or persistent
device fingerprints. Reports run after every successful session refresh, even if
the profile is unchanged; pending native metadata lookups are cancelled on account
transitions. Native bridges distinguish Android, Windows and Linux shells;
browser display mode distinguishes browser/PWA and user-agent OS detection is
approximate. Android and Linux shell versions are reported when available; Windows shell
versions currently remain unknown because that host bridge does not expose them.
Legacy clients are not guessed from user agents: their metadata remains unknown.
A shared browser/PWA cookie records the most recently reported mode. Adoption
counts use sessions active in the last 30 days, including subsequently expired or
revoked ones; distinct users can appear in several groups. Sessions are not
physical devices, downloads or installations.

Feature counts describe current saved definitions, including paused reminders.
Notes are excluded from nag/alarm/escalation metrics. Repeating nags require a
persistent notification and a positive sound interval; alarm repetition is not
counted as a separate nag. Types and schedules include notes. History metrics
use retained occurrence timestamps, with current waiting/snoozed totals and
30-day first-notification, completion and escalation totals. Escalation timestamps
are not a full audit of repeated escalations or delivery confirmation. Sharing
and assignment user counts refer to creators. Refresh reads a consistent database
snapshot; the dashboard does not subscribe to every user's live events.

The PostgreSQL/HTTP regression is `scripts/dev/admin-stats.integration.test.ts`,
run by `npm run test:integration` with `DATABASE_URL` pointing at a migrated
disposable database whose name ends in `_test`; it fails, never skips, without one.
It replaces that test database's users and email codes. CI runs it against a
Postgres service; the normal `validate` leaves it out and needs no database.
