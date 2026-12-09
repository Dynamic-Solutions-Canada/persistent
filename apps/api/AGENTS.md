# API guidance (`apps/api`)

- **Per-user scoping is mandatory.** Every query that reads or writes a domain
  row (`Reminder`, `ReminderOccurrence`, `PushSubscription`, `Passkey`) must
  include `userId` in its `where` (the passkey _authentication_
  lookup by `credentialId` is the one exception: it's the anonymous login path
  that establishes the user). Get it with `requireUserId(request)`. For
  edit/delete, first `findFirst({ where: { id, userId } })` and 404 if missing;
  never trust a path id alone. `EmailCode` is keyed by **email rather than
  `userId`** (it predates the user it signs up), so it is neither user-scoped nor
  cascade-deleted: scope it by the authenticated user's own stored email, and
  remember it when deleting an account
  (`docs/auth-architecture.md`).
- **Shared reminders are the only cross-user grant.** A recipient query must
  filter `ReminderShare.recipientId` by `requireUserId(request)` and join through
  that exact reminder. Every grant permits editing and completion. Sharing with an
  existing account only creates a `ShareRequest`, which grants nothing until the
  recipient accepts it (`lib/share-requests.ts`); never read `ShareRequest` to
  decide access, and never let sign-in claiming convert one. Every current
  member can view the roster and invite others. Only the owner or
  original inviter can remove a member or pending invitation; leaving removes
  only the actor's grant. Reminder deletion remains owner-only.
  Membership changes and invitation claims lock the canonical reminder before
  changing grants, then recheck authorization after waiting. Use
  `lib/sharing-access.ts` for this lock order, also for full definition edits
  that write a recipient's personal preference, all focused text and checklist
  definition/presentation writes, checklist progress writes, and
  explicit Undo done. Undo checks the acknowledged timestamp atomically and restores
  only that firing, with fresh personal alert state for every current member.
  An occurrence tick must check live status in its atomic SQL update, so Done
  remains terminal even if completion races the earlier status read.
  Each grant stores personal shade prominence and original inviter attribution.
  Recipient definition writes must preserve the owner's prominence. Completion
  and definition changes reach all participants; snooze and alarm
  escalation belong to the participant acting on the firing. A recipient may
  delete their own share without deleting the owner's reminder. Invitations for
  unknown addresses never grant access until a verified sign-in claims them;
  past recipient suggestions are scoped by their owner id.
- **Assignment is distinct from sharing.** The assignee owns the new `Reminder`
  and all its firings, created from the validated draft in `ReminderAssignment`
  only once they accept (`REQUESTED`, an existing account) or verified sign-in
  claims it (`PENDING`, an unknown address). Sign-in claims only `PENDING`.
  The creator can only read progress through a `creatorId`-scoped assignment query;
  they cannot edit, finish, or receive alerts for the assignee's reminder. A
  recipient's deletion records a decline before removing their reminder.
- **AI assistants act as the user, with less.** `/mcp` authenticates only with a
  bearer token from our OAuth server (`lib/oauth/`), resolved to the granting
  user; it never reads the session cookie, and no `/api` route accepts a bearer
  token. Tools call the same `lib/reminder-operations/` functions as the routes,
  so every scoping rule above applies unchanged. On top of that, every write tool
  first calls `requireAgentWritable` (`lib/mcp/access.ts`), which refuses any
  reminder involving someone else: shared, offered (a pending invitation or share
  request counts; it is read only to restrict, never to grant), or assigned. Keep
  that guard in the MCP layer, not in the shared operations, which must keep
  admitting share members. See `docs/agent-access-architecture.md`.
- **Administration is aggregate-only.** `User.isAdmin` permits cross-user counts
  only after `requireAdmin(request)` rechecks the database grant. Keep this exception
  confined to `lib/admin-stats.ts`; never expose account or reminder content.
  Client metadata writes must scope both user id and the current session cookie.
- **Validate at the boundary.** Parse request bodies with the Zod schemas from
  `@persistent/shared` (e.g. `reminderInputSchema.safeParse`) and throw
  `badRequest` on failure. Don't hand-roll shape checks.
- **Errors:** throw `HttpError` and friends from `lib/http-error.ts`; the global handler in `app.ts` preserves English `{ error }` and adds stable `code` plus localized `message` for newer clients. Express 5 forwards
  rejected promises automatically: async route handlers may throw directly.
- **Env:** import `env` (and `demoMode`, `clientOrigins`) from `lib/env.ts`. Adding
  a variable takes **two** edits: the schema in `lib/env.ts` _and_ the api
  service's `environment:` block in `compose.server.yml`, which enumerates what the
  container actually gets (the host `.env` is not copied into the image). A key in
  one but not the other is silently `undefined` in production; `lib/env.test.ts`
  fails the build if they drift. Optional vars arrive from compose as `""`, not
  absent: wrap validators like `.email()`/`.min()` in `blankToUndefined`.
- **Realtime + push on writes:** after mutating reminders/occurrences, call
  `broadcast(userId, …)` (`lib/realtime.ts`) so open clients refresh, and use the
  `dispatchToUser` / dismiss helpers so notifications stay in sync across devices.
  On reminder writes (which have no fire/dismiss payload) also call
  `nudgeNativeSync(userId)`: an FCM-only `sync` so native devices re-pull
  `/api/sync/occurrences`; open web clients converge over WS. A checklist
  tick needs it too: notification text is built from the firing's _unticked_ items
  (`notificationBody(reminder, checkedItemIds)`), so a tick makes an already-armed
  alarm's body stale. Every surface that renders a notification (the fire/escalate
  payloads, the silence downgrade, `buildDeviceAlarms`, and the escalation email) must
  pass the occurrence's `checkedItems`, never the reminder alone. The nudge is for
  writes that change what a device would _show or play_ (a reminder's own tones ride
  the armed alarm too, so changing one makes it stale exactly as a rename does): `POST
/api/reminders/:id/hide-checked` is a reminder write that deliberately skips it
  (and push), because collapsing ticked items is presentation only: the body is
  built from the unticked items either way, so no armed alarm goes stale. WS alone
  is enough there. `POST /api/reminders/:id/items`, `POST
/api/reminders/:id/items/order`, `POST /api/reminders/:id/items/:itemId`, and
  `DELETE /api/reminders/:id/items/:itemId` are the opposite case and do nudge:
  an added item arrives _unticked_, a reorder changes the order the body lists
  items in, and a rename or deletion changes its words, so these writes
  change what a live firing shows, except on a note, which notifies nobody and so has
  nothing to re-post.
- **Reading-view text edits:** `PATCH /api/reminders/:id/content` validates a
  title or note body with the shared schema and updates only those fields. It
  uses the same owner or explicit share-grant lookup as other edits. A changed
  scheduled reminder nudges native devices because its alert text may change;
  a note only needs the WebSocket broadcast.
- **Concurrent edits:** full-editor updates compare `expectedUpdatedAt` after the
  canonical reminder lock; focused text and item renames compare `expectedText`.
  Return 409 on conflicts and log safe identifiers without text or request bodies.
  Definition writes advance the version even within one millisecond. Presentation
  and tick writes preserve it. Keep optional comparison fields for legacy clients.
- **Scheduler:** `lib/scheduler.ts` owns materialization, the tick loop, and the
  snooze/escalation/miss sweeps. On reminder create/update, materialize the
  changed reminder immediately (don't wait for the 5-min cycle); on update, drop
  `PENDING` occurrences first so the new schedule re-materializes cleanly. The two
  **timeless** kinds are the exception (`isTimeless`): materialization deliberately
  expands nothing for an **unscheduled** reminder (kind `none`); its single firing
  comes from `ensureUnscheduledFiring`, called only on the edits that ask for one
  (see `packages/shared/src/schedule-transition.ts`). It also expands nothing for a **note** (kind
  `never`), which has no occurrences by definition. Never move either back into a
  materialization pass: a loop that re-creates a firing resurrects nags the user
  has confirmed. Turning a reminder into a note **retires** its live firings, one
  of only two edits allowed to clear an unconfirmed firing.
  Each
  occurrence is independent: a fresh fire (or revived snooze) never supersedes the
  reminder's other still-unconfirmed firings, so a reminder with several times of
  day shows one notification per fired occurrence, each acknowledged separately.
  (The old `keepNewestForReminder` collapse was removed; `SUPERSEDED` is now a
  legacy-only status the scheduler never assigns.) See
  `docs/notification-behavior.md` for the full done/silence/snooze contract.
- **Time zones:** schedule expansion is the only place that converts local
  times to instants: always go through `expandSchedule` (luxon, DST-correct),
  using the owning user's `timeZone`. Never construct firing instants ad hoc.
  `apps/web/src/lib/schedule-preview.ts` mirrors these rules for the editor's
  "fires next" line: a new schedule kind has to land in both, or the preview
  quietly disagrees with what the server will do.
- **Serialization:** convert Prisma rows to client DTOs via `lib/serializers.ts`
  so the JSON matches the shared Zod schemas (dates as ISO strings, etc.).
- **Tests:** pure logic (schedule expansion, formatting) gets `*.test.ts` next to
  the module, run by Node's test runner via `npm test`. **A test that imports a
  feature module needs a `DATABASE_URL` first.** Routers and most of `lib/` reach
  `lib/env.ts`, which throws when it is missing, and that throw happens at _import_
  time, so the test file fails before a single assertion runs. Set
  `process.env.DATABASE_URL ??= 'postgresql://localhost:5432/test'` and then
  `await import(...)` the module, as `lib/env.test.ts` and
  `routes/reminders.routes.test.ts` do. A static import cannot work: it is hoisted
  above the assignment. This is worth knowing because the failure looks like a
  broken suite rather than a missing variable, and a guard test that never runs
  protects nothing while still appearing in the file listing.
