# Data + event contract

How data loads and how live updates flow. Mirrors printstream's model, scoped per-user instead of per-tenant.

## Presentation language

Same-origin authenticated `apiFetch` requests carry `X-Persistent-Locale`; external public promo requests with omitted credentials do not. API errors retain English `error` and add stable `code` and localized `message`. Device alarm reads carry language as presentation metadata, not a new schedule or authorization rule. Native language synchronization runs independently of authentication/alarm readiness, and a slow native read cannot overwrite an OS choice with older web storage. Email language is a separate account preference. Locale/region changes rerender existing UI and republish widget display strings while preserving drafts and account-bound offline caches. See [localization](localization.md).

## Loading

### Account announcements

`GET /api/announcements` returns the curated announcements this account has not viewed and is in the audience for. News about a change to something people already had (the themes default, for example) sets `existingAccountsBefore` to the release that made the change, so accounts created afterwards never see it. The audience stays on the server; the response carries only the shared fields. The dialog waits for refreshed startup data and any existing dialog; reminder deep links take priority. Opening, refreshing, backgrounding, or closing the app does not count as viewing. Closing the announcement (including Back, Escape, or the backdrop) queues `POST /api/announcements/:id/viewed`.

`AnnouncementView` stores the first dismissal time under the authenticated user's id and a stable announcement id. Its composite primary key makes retries and simultaneous dismissals idempotent; account deletion cascades to these records. `announcement.viewed` invalidates unread state on the account's other open clients, and reconnect refreshes it again. Unread lists are excluded from offline storage; queued dismissals retain the normal account binding and confirmed-session replay gate. Announcement load failures cannot prevent access to reminders.

To publish another announcement, add its title and paragraphs to the API's `lib/announcements.ts` catalog with a new permanent id, newest first. Editing an existing id does not make it reappear for accounts that already dismissed it.

### Public app catalog

Settings' "Our other apps" page reads the public promo manifest using `apiFetch` with credentials omitted, then validates it with the shared promo contract. This optional query cannot block startup. Its last valid manifest lives in a separate, account-independent localStorage entry, with bundled JSON and icons as the first offline fallback; it is excluded from the account-bound query cache. Refresh failures retain the displayed catalog and log a safe failure category without showing a toast. New remote icons use a bounded service-worker cache. The catalog has no account data, mutations, or WebSocket invalidations.

### Reminder data

All data loads over guarded HTTP via `apiFetch` (`apps/web/src/lib/apiClient.ts`) wrapped in TanStack Query hooks (`apps/web/src/data/`). Responses match the Zod schemas in `@persistent/shared`.

The query cache is persisted to localStorage (`apps/web/src/lib/persistQuery.ts`) so reminders/occurrences render offline; reminder writes apply optimistically and queue while offline, replaying after the server confirms the account on reconnect via mutation defaults registered in `lib/queryClient.ts` (`resumePausedMutations`). Auth queries and credentials are excluded from persistence. A separate public account profile permits reopening offline for up to seven days after the last successful session check. Persisted data and queued writes carry that account's id; an absent, expired, or different profile rejects the cache before hydration. Sign-out, account deletion, or a server response without a session removes the profile, personal cache and queued writes. A different server account also clears the previous account's local state before enabling requests.

On initial opening, and on foregrounding after an absence of five minutes or more, `StartupDataGate` keeps mounted pages hidden behind the shared spinner until their active queries refresh, including restored cache hits. A return after a shorter break, to a page that was showing confirmed data when it was hidden, refreshes the same way behind the visible page (GitHub issue #38): the session is re-confirmed and queued writes still wait for it, and an account change or a failed refresh covers the page as before. The cover is no longer put up when the page is hidden, since the length of the break is not known yet; after a long absence it goes up synchronously on return, before the next render, so at most the frame a native host kept from before backgrounding can show until then. Android resume, document visibility and the desktop `checkForUpdate` host message all use this path. Keeping the pages mounted preserves dialogs and editor drafts. Reconnect can cancel an in-flight query while resetting access grants; the gate joins its replacement rather than treating cancellation as a request failure. Real replacement failures still show Retry. Portalled dialogs temporarily close their modal surface while keeping content mounted, so cached dialog content cannot escape the spinner. Automatic Windows widget publication also waits for refreshed data. Offline startup releases the owned cached data with a visible status and Reconnect action, rather than waiting indefinitely. A network failure or eight-second session timeout gets one fresh probe with a three-second deadline before offline fallback; HTTP failures and invalid session responses show Retry and never grant fallback access. Domain requests stay paused until a successful server session check, so connection detection alone cannot replay saved writes. Public sign-in configuration bypasses this gate.

New reminders created offline queue for the server; their on-device alarms are scheduled after reconnect and native sync. Queueing applies whenever the session is not confirmed: the device has no network, or the app found the server unreachable when it last checked. The editor then closes as it does after a save (`sendOrQueue` in `apps/web/src/lib/sendOrQueue.ts`). When the server stops answering during a confirmed session, the request is sent and fails instead, with no answer or with a gateway's error page: `apiFetch` reports "Can't reach Persistent" in the user's language and the form stays open with the draft (GitHub issue #91). Assignments are never queued, and an edit to a reminder someone else shared is reported as saved only once the server confirms it, because the offline cache does not keep it. Previously scheduled Android alarms continue to work offline. Received shared firings are removed from the persisted offline cache; recipient access is rechecked by the server on reconnect or mutation. Assignment and administrator aggregate queries are also excluded from the offline cache. An assigned reminder is owned by its assignee and follows the normal owned-reminder cache.

`GET /api/shares/received` is the live recipient projection. Each grant includes the editable reminder definition, its latest firing state, and the next firing instant calculated in the owner's time zone. The web places those definitions beside owned reminders in Current, Upcoming, and Notes; History uses the shared occurrence feed. A full Shared with me list is reachable from Settings. Received definitions and firings stay out of the persisted offline cache so revoked access does not survive there.

`GET /api/requests` lists share and assignment requests addressed to the signed-in account (`incomingRequestListSchema`): kind, id, title, type, sender name and time, and nothing else about the reminder. `POST /api/requests/:kind/:id/accept` or `.../decline` answers one; both are online-only and scoped to the recipient. The web shows requests at the top of Current and of Shared with me. Accepting a share sends the same `share.changed`, `reminder.changed` and native sync nudge a new grant does; accepting an assignment starts the assignee's reminder.

**History pages; the other feeds don't.** `GET /api/occurrences?scope=history` returns `{ occurrences, nextCursor }` (`occurrenceListSchema`) and takes a `?cursor=<occurrenceId>`; the client walks it with `useInfiniteQuery` behind a "Show more" button. It is the only feed that grows without bound (nothing prunes acknowledged occurrences, so a daily reminder adds ~365 rows a year and each carries a denormalized copy of its reminder), whereas active ("what is nagging") and upcoming ("what is next") are small by construction and still return whole with `nextCursor: null`.

Search filters History through `POST /api/occurrences/history/search` with `{ q, cursor? }` (`historySearchSchema`, at most 200 characters): a POST so the term stays out of the URL that the server's access log records. The server matches the reminders the person can see with the same rule the web uses for its in-memory lists (`reminderMatchesSearch` in `packages/shared/src/search.ts`: every word, case- and accent-insensitive, in the title, details, checklist items or medication names) and pages only their firings. The API does not log the term, and the web keeps search results out of the persisted offline cache.

The occurrence's reminder projection includes `hideCheckedItems`. History cards use it with that occurrence's checked ids so they draw the same collapsed checklist preview as Current and Upcoming.

The page query orders by `[scheduledFor desc, id desc]`, a **total** order. One reminder cannot have two firings at the same instant (`@@unique([reminderId, scheduledFor])`), but different reminders routinely share one (everything set to 09:00 fires together) and history spans all of them, so without the id tiebreak a cursor landing inside a tie would skip or repeat those rows. A cursor whose occurrence no longer exists (its reminder was deleted mid-paging) returns an empty page rather than erroring, which the client reads as "no more".

Full-editor saves send `expectedUpdatedAt`, captured from the server row when the editor opens and retained through offline queueing. Under the canonical reminder lock, PUT compares that version with the current row and returns **409** on a mismatch. Definition writes advance the token by at least one millisecond, including SQL checklist writes, so overlapping saves cannot reuse the same timestamp. The open editor retains the draft and offers an explicit Load latest action. It never silently reports a rejected save as successful. Legacy queued writes without a version still use `clientEditedAt`; stale ones also return 409.

Focused title/body edits send `expectedText`, captured when the field opens. The locked PATCH compares only that field, so unrelated text edits can both save. A conflict retains the inline draft and displays an error. Missing comparison fields preserve compatibility with older clients. WebSocket reconnect invalidates owned reminders as well as shares, catching changes missed while disconnected.

## Editing text in the reading dialog

`PATCH /api/reminders/:id/content` accepts a validated title or note body change. It updates only those columns, leaving schedules, checklist items, ticks, and sharing untouched. Body edits are limited to non-checklist notes; checklists use their item operations. The route requires ownership or an explicit edit grant, broadcasts `reminder.changed`, and nudges native devices when notification text could have changed. The web updates its reminder cache optimistically and invalidates owner and received-share projections on settle. Focused text changes update both projections optimistically; guarded per-row rollback cannot restore revoked content or overwrite a newer update. Full-editor optimism preserves the server version token and applies only to the owned definition; recipient schedule and firing projections refresh from the server.

The owner reminder list includes `shareCount` and `invitationCount` for card markers and Share button counts. `invitationCount` covers everyone asked who is not a member yet: email invitations and requests awaiting an answer. Both counts come from the owner's scoped list query. Received reminders are marked Shared from their explicit share grant. Mutation responses and older offline cache rows default the counts to zero until the owner list refreshes.

Nonempty checklist additions in the reading view commit through the normal add-item mutation when focus leaves the field or the view unmounts, including Back. Empty or whitespace-only drafts produce no mutation. The editor adds rows to its form immediately; Save includes typed rows, and Cancel uses the existing discard guard.

## Live updates (WebSocket `/ws`)

One reconnecting socket per signed-in client (`apps/web/src/lib/wsClient.ts`), authenticated by the session cookie at upgrade and bound to the user on the server (`apps/api/src/lib/ws-hub.ts`). The server fans events to all of that user's sockets with `broadcast(userId, event)`. Clients only listen: none sends messages on this socket, and the server accepts only very small ones, so anything a client has to say goes over HTTP.

**Events are invalidation hints, not data and not auth proof.** The client maps each event to TanStack Query cache invalidations; sensitive data is then re-fetched over guarded HTTP. Never trust an event payload as authorization, and never poll in components.

Event types (`packages/shared/src/ws-events.ts`):

| Event                  | Meaning                                                                     | Client reaction                                                                                                                 |
| ---------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `occurrence.fired`     | an occurrence became due                                                    | invalidate active/upcoming/history occurrences + reminders                                                                      |
| `occurrence.changed`   | status changed (ack/undo/snooze/escalate)                                   | invalidate active/upcoming/history occurrences + reminders (a confirmed one-time or unscheduled reminder drops out of Upcoming) |
| `reminder.changed`     | a reminder was created/updated/deleted                                      | invalidate reminders + occurrences (active/upcoming/history)                                                                    |
| `share.changed`        | a grant or invitation changed                                               | invalidate received reminders, owner reminder sharing counts, and owner share lists; reset received caches after access removal |
| `assignment.changed`   | an invitation or assignee firing changed                                    | invalidate the creator's status view and assignee assignment labels                                                             |
| `request.changed`      | a request to this user arrived or ended                                     | invalidate the incoming requests list                                                                                           |
| `connectedApp.changed` | an AI assistant was connected or disconnected                               | invalidate the connected-apps list in Settings > Account                                                                        |
| `account.changed`      | the account's profile changed on another device (time zone or a preference) | refetch the session profile, which holds the account time zone every schedule is read in                                        |
| `dismiss`              | clear a shown notification everywhere                                       | native clients close it                                                                                                         |
| `silence`              | stop an escalation alarm but keep nagging                                   | native clients downgrade the alarm                                                                                              |
| `ping`                 | heartbeat                                                                   | ignored                                                                                                                         |

An AI assistant's writes through `/mcp` run the same reminder operations as the REST routes (`apps/api/src/lib/reminder-operations/`), so they emit exactly the same events, dismissals and native sync nudges as the user acting in the app ([agent access](agent-access-architecture.md)).

After a local Done action settles, the web client also invalidates the active, upcoming, and history occurrence feeds and the reminder list. This refreshes History and removes a confirmed single-firing reminder from Upcoming even if its own WebSocket event is delayed.

The web client is not the only consumer. The Windows tray app opens its **own** `/ws` connection when its optional notifications are turned on, because the page it hosts is suspended while the flyout is hidden. The socket is only an invalidation and immediate-dismiss path. On startup, reconnect and relevant events, the host pulls the server-computed device alarm projection from `/api/sync/occurrences?alarmsOnly=true`. This gives it display-ready text and presentation flags without duplicating reminder or escalation rules. See [`desktop-architecture.md`](desktop-architecture.md). The Linux resident host uses the same projection and authenticated invalidation contract, with independent native presentation. See [`linux-desktop-architecture.md`](linux-desktop-architecture.md).

The Windows widget is a downstream projection of the normal web queries, not another API or socket consumer. While the authenticated page is awake, `DesktopWidgetSync` reads the same reminders and active-occurrences caches as `UpcomingPage`, applies their shared selector, and sends at most four preformatted rows through the WebView bridge. Opening the Widgets Board asks the host to wake the page briefly and refetch both feeds; the provider then reads the atomically replaced local snapshot. No event payload, session credential, schedule, or reminder DTO crosses into the provider. See [`desktop-architecture.md`](desktop-architecture.md#windows-widgets-board).

## Cross-device dismiss

When an occurrence is acknowledged or snoozed from any device, the server broadcasts `dismiss` over WS and sends an FCM `dismiss` push, so the notification clears on every one of the user's native clients. A shared completion also clears that firing for every participant; a personal snooze clears only the actor's devices. Each occurrence is independent, so a `dismiss` only ever clears the one occurrence that was acked/snoozed: a reminder's other still-unconfirmed firings keep nagging on their own.

`POST /api/occurrences/:id/undo-done` accepts `{ acknowledgedAt }` from the selected History occurrence. Under the canonical reminder lock, ownership or a current share grant permits an atomic ACKNOWLEDGED-to-FIRED transition only for that timestamp. A stale retry or a definition now kept as a note returns 409. The occurrence id, scheduled time, checklist ticks, and reminder schedule stay unchanged. Owner and recipient snoozes/escalations are cleared, and automatic alarm escalation is silenced, including for recipients without prior personal alert state. Inherent ALARM reminders still ring. Assignment progress is recalculated. Existing email-delivery guards are preserved.

`occurrence.changed` refreshes the owner's web and desktop clients; recipient `reminder.changed` events and native sync nudges refresh all current participants. The web mutation invalidates active, upcoming, history, reminders, and received shares on settle. Its registered default supports account-bound offline replay; recipient writes remain excluded from offline persistence. History opens the selected occurrence rather than substituting the reminder's current firing.

`POST /api/occurrences/:id/snooze` accepts either `{ minutes }` for a duration or `{ until }` with an ISO instant for the in-app "Until" choice. The server starts a duration when it handles the request, but keeps an exact `until` time unchanged. An `until` time must still be in the future and no more than one year away when the request arrives. If an offline action arrives after its chosen time, the server rejects it and leaves the firing active.

Three server-side paths emit `dismiss` without the user acting on the occurrence itself: deleting a reminder (its active occurrences are cleared from every device after the cascade), giving a real schedule to a previously **unscheduled** reminder (schedule kind `none`), which retires the single firing it got for being unscheduled, and turning a reminder into a **note** (schedule kind `never`), which retires every live firing because the reminder no longer reminds. All three broadcast over WS and send an FCM `dismiss` per occurrence, exactly as an ack does. See `docs/notification-behavior.md` §6 for why rescheduling is otherwise never allowed to clear an unconfirmed firing, and §7 for what a note is.

The reverse edit (taking a reminder's schedule away) emits nothing: its unconfirmed firings are real and stay put, and the unscheduled firing is minted only when none of them are (`ensureUnscheduledFiring`), so there is never a second, indistinguishable card for the same reminder.

`POST /api/occurrences/:id/ack` only applies to a _nagging_ occurrence. Allowed when the occurrence is `FIRED`/`SNOOZED`/`ESCALATED`, or `PENDING` but already **due** (`scheduledFor <= now`: the native on-device alarm can fire up to one tick before the server flips it to `FIRED`). Re-acking an already-`ACKNOWLEDGED` one is an idempotent no-op (safe for offline-queue / native pending-ack drains and retries). Acking a **not-yet-due** `PENDING` occurrence, or a terminal one (`SUPERSEDED`/`MISSED`), is rejected with `409`. This guard is load-bearing: marking a future `PENDING` occurrence `ACKNOWLEDGED` before its fire time would silently cancel the firing on every channel (the tick only fires `PENDING`; `/api/sync/occurrences` stops shipping it, so the on-device alarm is cancelled on the next sync). See `apps/api/src/lib/occurrence-ack.ts`.

## Cross-device silence

Silencing an **escalation** alarm (`POST /api/occurrences/:id/silence`) is _not_ a dismiss: the occurrence stays `FIRED` and keeps nagging; only the loud alarm stops, and it never escalates again (`escalationSilencedAt` suppresses the sweep and the on-device escalation alarm). The server reverts `ESCALATED → FIRED`, then broadcasts a `silence` WS event **and** sends a `silence` push so every device downgrades its ringing alarm to a soft notification instead of clearing it.

## Sharing membership and personal notification placement

`GET /api/shares/:reminderId` requires ownership or an explicit current share and returns the owner plus members, requests awaiting an answer (`awaitingResponse`), and pending email invitations. Removing a request withdraws it. Each row's `canRemove` is true only for the owner or original inviter. Current members may invite additional people directly. Repeated adds preserve the original inviter, and verified invitation claims carry that attribution into the new grant. Removal, leaving, and new grants invalidate every current member's roster over WebSocket; a removed member is invalidated too. Only the owner can delete the reminder. Membership writes and verified claims serialize on the reminder row and recheck authorization after acquiring the lock. This preserves the 20-person limit and prevents a removed member from granting access through a waiting request. Invitations are invalidated after persistence, before email delivery, so a delivery failure leaves a visible invitation that its owner or inviter can retry.

Shade prominence is personal: the owner stores theirs on the reminder; a shared member stores theirs on their grant. Received editor projections and device alarm sync use that participant's choice. Saving a shared definition updates the recipient's setting transactionally and omits the owner's prominence column.

## Checklist ticks

A `TODO` reminder's items live on the reminder (`typeData.items`, each with a stable client-minted id); the _ticked_ ids live per firing, on the occurrence (`ReminderOccurrence.checkedItems`). A repeating checklist therefore starts every firing blank: yesterday's ticks say nothing about today's.

A **note** (schedule kind `never`) has no occurrence, so its ticks go on the reminder: `Reminder.checkedItems`, via `POST /api/reminders/:id/check`, which takes the same `{ itemId, checked }` body and is rejected for anything that is not a `TODO` note. It broadcasts `reminder.changed` (WS only: a note notifies nobody, so there is no push to send and nothing on-device to re-sync). The column is cleared whenever the reminder stops being a note.

`POST /api/occurrences/:id/check` takes `{ itemId, checked }`; one item at a time, deliberately, rather than "here is the whole checked set": these mutations queue offline and replay later, and a whole-set write would let a stale replay wipe ticks made in the meantime. Each toggle is idempotent, so a replayed duplicate is a no-op. It applies only to a _nagging_ occurrence (`FIRED`/`SNOOZED`/`ESCALATED`): same guard as silence/snooze, so a toggle drained after the ack can't rewrite a finished firing's record.

Ticking every item **does not acknowledge** the occurrence; only Done clears a firing (`notification-behavior.md` §1). The server broadcasts `occurrence.changed` over WS **and** sends a sync nudge: the notification body is only the _unticked_ items, so a tick changes the text of an already-armed alarm. Native devices re-pull `/api/sync/occurrences` and re-post the nag silently (`alertOnce`, so a refreshed body never re-alerts); web clients converge over the WS event, while the FCM sync nudge is only for Android. The web client applies the toggle optimistically (`mutationKeys.checkOccurrenceItem`): a checkbox that waits for a round trip feels broken. The owner and recipient reading views use the same checklist controls. Checklist mutations update the live received-share cache optimistically alongside owned data, including the nested editable definition. On failure, rollback touches only a changed row still matching that write's optimistic value; it never recreates a missing or revoked row or overwrites a newer edit. Settled invalidation reconciles overlapping changes. Progress writes recheck the share grant after acquiring the reminder lock. A firing tick also checks live status in the atomic SQL write, so a concurrent Done cannot be followed by a change to its finished checklist. Received queries, received-targeted paused writes, and received rollback content are excluded from both persisted caches and restored legacy caches. Owned queued writes remain available offline, including completion and deletion whose optimistic result already removed the target from a list.

## Adding a checklist item

`POST /api/reminders/:id/items` appends one item to a `TODO` reminder's `typeData.items`. The reading dialog keeps Add item visible while a new row is typed, so extending a list doesn't mean a trip to the editor. Rejected for anything that is not a `TODO`, and at the 50-item cap (`MAX_TODO_ITEMS`). Replaying an existing item id remains a successful no-op even when the list has reached the cap.

The body is one item, `{ id, text }`, with the **id minted by the client** exactly as the editor mints it. That is what makes the write idempotent: an add replayed after an offline stretch carries the id it already used, the server sees the list already contains it, and nothing happens. One item at a time rather than a whole list, for the same reason a tick is per item: a stale whole-list replay would drop whatever was added in between, and a card has no business restating a definition it only shows part of.

The append is **one atomic `jsonb` statement** (`||` onto `typeData.items`), like a tick's, because the add row stays open for the next line: two adds are routinely in flight, and a read-modify-write would have both read the same list and the second overwrite the first. `updatedAt` _is_ bumped, unlike a tick's statement: this changes the definition, so a later-replayed older edit must lose to it (`isStaleWrite`). The shape of `typeData` is settled in TypeScript before the statement runs: Postgres does not promise WHERE-clause evaluation order, so a `jsonb_typeof` guard can't be relied on to run before `jsonb_array_length`.

`reminder.changed` over WS **and** a sync nudge; the same pair a tick gets, and for the same reason: the new item is unticked, so it joins the notification body of every live firing and an already-armed alarm's text is now stale. A **note** is the exception, as it is for a tick: it notifies nobody, so there is nothing to re-post and the nudge is skipped. Applied optimistically on the web (`mutationKeys.addTodoItem`, via the shared `withTodoItem`, which skips a duplicate id the same way the endpoint does): the item has to be on the list before the user types the next one.

Ticks are untouched. Adding an item is not a statement about what this firing has done, and it never confirms or excuses one (`notification-behavior.md` §1a).

## Deleting a checklist item

`DELETE /api/reminders/:id/items/:itemId` removes one item from the reminder definition. The owner or a recipient with an edit grant may call it. The SQL statement filters the current `typeData.items` array and clears that id from a note's saved `checkedItems` atomically. A missing id is an idempotent no-op, so an offline replay cannot remove a different item. A deletion changes live notification text, so it broadcasts `reminder.changed` and nudges native devices; notes need only the broadcast. The web applies `withoutTodoItem` optimistically.

Deleting the final item leaves an empty checklist with its Add item control, so the reminder can be filled again without changing its type.

## Reordering a checklist

`POST /api/reminders/:id/items/order` takes `{ itemIds }`: the whole list, in the order it should be in, and is what the drag handles in the reading dialog write. Rejected for anything that is not a `TODO`.

The body is a **ranking, not a replacement**, and the endpoint applies it as one: items are sorted by their position in `itemIds`, an id that no longer exists is ignored, and an item the list has gained since keeps its place at the end instead of being dropped. That is what makes a late-arriving reorder safe: the worst it can do is reshuffle, where a whole-list write would delete whatever the client hadn't heard about. It is also naturally idempotent: applying the same ranking twice lands in the same place.

Sorted in **one SQL statement** (`jsonb_agg … ORDER BY array_position(...) NULLS LAST`) rather than read-modify-write, because a reorder rewrites the entire list: a concurrent add read a moment earlier would otherwise be silently undone. `withTodoOrder` states the same rule in TypeScript for the optimistic cache update, so the two agree.

`reminder.changed` over WS **and** a sync nudge, like adding: the notification body lists the unticked items _in order_, so a reorder changes the text of an already-armed alarm. A note skips the nudge, as always.

**One write per gesture.** The checklist holds the order locally while the finger is down and sends it once the drag settles (`components/TodoChecklist.tsx` + `lib/useDragReorder.ts` `onCommit`); writing on every row crossed would put a request, a broadcast and a push on each step of a single drag. The editor needs none of that: it reorders form state, and nothing is written until Save.

Ticks are untouched by a reorder. Item ids are stable precisely so an item carries its ticked state as it moves (`notification-behavior.md` §1a).

## Renaming a checklist item

`POST /api/reminders/:id/items/:itemId` takes `{ text }` and is what clicking an item's text in the reading dialog, or typing in its row in the editor, ends up calling. Rejected for anything that is not a `TODO`, and **404 for an id the list no longer has**: a rename queued offline and drained after someone deleted that item must not resurrect it.

New clients send `expectedText`, captured when editing begins. The route locks the canonical reminder, rechecks the actor's share grant, and compares the stored item text before writing. A concurrent change to the same line returns **409** and the inline editor retains the draft. Changes to other lines do not conflict. Older clients without the comparison field retain last-arrival behavior.

Rebuilt in **one SQL statement** like its siblings (only the matching element's `text` changes; every other element and the order pass through), so a concurrent add or reorder is not undone by a read-modify-write. `withTodoItemText` states the same rule for the optimistic cache update.

`reminder.changed` over WS **and** a sync nudge: the renamed line is part of the notification body, so an armed alarm's text is stale without it. A note skips the nudge, as always.

**Ids and order are untouched, which is the point.** A rename changes what a line _says_, not which line it is, so a firing part-way through the checklist keeps its ticks against the same items (`notification-behavior.md` §1a).

## Hiding ticked checklist items

Whether a checklist is drawn with its ticked items collapsed is stored on the reminder (`Reminder.hideCheckedItems`) and set by `POST /api/reminders/:id/hide-checked`, which takes `{ hidden }` and is rejected for anything that is not a `TODO`. It exists as stored state for one reason: so a list left collapsed on one device is still collapsed on the next.

It is the one **display** preference that is server-synced. The rest (time format, theme, this device's own chosen sounds, the default shade prominence) are deliberately per-device in the web client's localStorage: they describe a device, whereas this describes one _list_. A _reminder's_ own tones (`Reminder.sounds`) are the counterpart to its own `shadeProminence`: part of the definition rather than a preference, so they sync with it.

Whole state (`{ hidden }`) rather than a toggle, unlike a tick: there is a single flag, so a stale replay can only restore a view the user themselves chose, while "toggle" replayed twice would land on the opposite of what they asked for.

`reminder.changed` over WS, and **no** push and **no** sync nudge, unlike a tick. Notification text is built from the _unticked_ items either way, so no armed alarm goes stale because someone collapsed a list, and nothing about the done/nag guarantee is affected. Applied optimistically on the web (`mutationKeys.hideCheckedItems`), like the tick it sits beside.

Deliberately not part of `PUT /api/reminders/:id`: that endpoint replaces the whole definition from the editor form, and this is set by a button in the reading dialog the editor never shows; routing it through the form would make every collapse a full-definition write racing a real edit from another device. So the update path leaves the column alone, and nothing clears it: the worst a leftover can do is collapse a list the user themselves collapsed, and only once something is ticked again.

The hide-checked write uses the canonical reminder lock and rechecks sharing access. It explicitly preserves `updatedAt`: presentation changes must neither invalidate an editor draft nor reset its definition conflict token.

## What the device arms vs. what it lists

`GET /api/sync/occurrences` answers two different questions in one round trip, and the difference is worth keeping straight:

- **`alarms`**: what the device should _arm_: everything due plus the next 48 hours, expanded server-side into concrete on-device alarms (`deviceAlarmSchema`, `lib/device-alarms.ts`). Every entry is an exact alarm the OS has to hold, which is why the window is narrow.
- **`agenda`**: what it should be able to _list_: seven days of firings plus every **note** (`deviceAgendaEntrySchema`). Read-only by construction (no sound, no persistence level, no escalation instant, nothing that could ring) and stored on the device in its own `AgendaStore`, never `AlarmStore`, so no code path that arms alarms can reach it. Where both describe the same firing the alarm set wins: it is what the phone is actually about to do.

Only the Android Auto screen reads the agenda (`alarm-architecture.md`), but the server sends it to every native client and both sync paths store it: the JS bridge (`AlarmPlugin.setAgenda`) and the native `SyncClient`, so a foreground and a background sync leave the device holding the same list. A note appears there with **no** `occurrenceId` and `note: true`: it has no firing, so there is nothing to Done, and the flag is what stops a surface offering it anyway.

The agenda is additive to an older client, which simply ignores it, and absent from an older _server_, which leaves a new client's list at whatever the alarm set covers.

## Native sync nudge

Reminder create/update/delete has no self-contained fire/dismiss payload, but a device still needs to re-derive what it should schedule/show (a renamed reminder, a changed schedule, a deletion), as does a checklist tick, which rewrites a live notification's body. Alongside the `reminder.changed` WS broadcast, the server sends an FCM `sync` push (`nudgeNativeSync`) so a native device with a live bridge resyncs promptly. Open web clients converge over `/ws`. A fully-closed device can't act on the `sync` push itself (that resync needs the WebView's session), but it no longer has to wait for its next open: the native `SyncWorker` re-pulls and reconciles autonomously (~15 min + on connectivity, authenticating with the WebView cookie; see `docs/alarm-architecture.md`). So the `sync` push and the fire/dismiss pushes are just insurance that shortens the catch-up window; the background worker is the closed-app backstop.

## Legacy Android update compatibility

`GET /api/app/latest-release` is public and now returns `null`. Old direct-flavor bundles still call it, but the Google-signed APK now distributed through GitHub cannot replace their different package/signing identity. Never offer that APK to the old in-app installer. The hosted UI detects the direct build by its Update plugin and displays a dismissible, once-per-installation migration notice, with permanent Settings guidance. Both GitHub APK downloads and Google Play are offered; the Store is optional. Signing into the same account in the new app restores server-saved reminders. Local preferences and unfinished offline edits are not transferred between these separate apps.

All checklist definition mutations (append, reorder, rename, delete) use the same parent row lock as full-editor saves and membership changes; hide-checked uses that lock too while preserving the definition version. Type, item existence, and authorization are checked after waiting, so a concurrent type change or grant revocation cannot authorize a write from an outdated snapshot. Independent item operations preserve each other; simultaneous ticks and reorders use last-arrival state for the same item/order. This is conflict detection and live convergence, without character-by-character merging or cursor presence.
