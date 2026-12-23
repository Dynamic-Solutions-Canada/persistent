# Notification & alarm behavior contract

This is the source-of-truth specification for how a reminder behaves once it fires across the in-app UI, the native Android notification/alarm, and the Windows tray app's optional toast. It is intentionally device-agnostic: every native surface must converge on the same outcome. The browser manages reminders but does not send notifications.

Background model lives in [`alarm-architecture.md`](alarm-architecture.md) (device-scheduled + server backup) and the state machine in [`data-event-contract.md`](data-event-contract.md). This doc is the _user-facing guarantee_ those mechanisms exist to deliver.

## Language and formatting

Language changes reword application labels and the designated escalation marker, preserving user-authored text, medicine names/doses, occurrence identities, schedules and armed Done confirmation. Region, time zone and an explicit 12/24-hour choice remain separate. Windows immediately replaces already-visible notifications in the selected language; this can restart alarm audio and reset an unsubmitted snooze dropdown, an explicitly accepted trade-off. The gated native state owner serializes presentation/removal so a concurrent completion or sign-out cannot resurrect an obsolete toast. Build evidence does not establish installed OS delivery; see [localization](localization.md) for runtime limits.

## Vocabulary

- **Occurrence**: one firing of a reminder (`ReminderOccurrence`). A reminder with three times of day, or a repeating schedule, produces many occurrences.
- **Fire**: the moment an occurrence comes due and first appears. Each occurrence fires exactly once.
- **Nag**: the _follow-up_, not the first appearance: everything that keeps a fired-but-unconfirmed occurrence in front of the user afterwards (re-appearing when swiped away, the `PERSISTENT` nag interval, the escalation). User-facing copy must keep these apart: "it nags as soon as you create it" describes a first fire as a follow-up, which is what made the two read as the same thing.
- **Notification**: the soft nag: a notification that re-appears until confirmed (and, on `PERSISTENT` reminders, optionally nags again on an interval). A nag **presents itself again**, it doesn't just make a noise: it returns to the top of the shade and peeks like a newly-arrived notification. A reminder the user has to confirm is worth interrupting for twice, and a sound is missable: under a stack of newer notifications, or on a muted phone, a re-sound alone is nothing. On Android the interval holds while the phone sleeps with the screen off: each follow-up wakes the phone itself rather than waiting for something else to. Only in Android's deepest idle state are follow-ups spaced out (at least 90 seconds apart across all reminders), so they never delay another reminder's first fire.
- **Vibration on Android:** a reminder's first notification and each nag buzz as notifications, so Android's notification vibration setting and silent mode can stop them, and so can "Vibrate for reminders" (Settings > This device). An alarm buzzes as an alarm: only Android's alarm vibration setting stops it.
- **Alarm:** the hard nag. Android uses looping sound, vibration, and a full-screen surface that is not dismissable. The Windows companion uses its looping Alarm notification while the PC is awake and the app is running. A reminder is an alarm either because its persistence is `ALARM`, or because a `PERSISTENT` reminder **escalated** (after N minutes, or at a wall-clock time) from notification to alarm.
- **Confirm / Done / acknowledge**: the user explicitly marks the occurrence complete. This is the _only_ thing that ends a nag for good.

**"Fire" is the model's word, not the user's.** It is the right word here, in the schema (`firedAt`) and in the code (`fireOccurrence`, `firingOrder`), because it names the event the whole state machine turns on. But the user never sees it: the UI says the reminder **notifies you**: "Notifies you today at 2:50 PM", "Never notifies you, a note", "won't notify you until you turn it on". A reminder notifying you is the thing they actually experience; "fires" is jargon for a concept they don't have to hold. Keep the split when adding copy: reach for "fires" in a comment or an identifier, and "notifies you" in anything rendered. The Nag distinction above still holds on both sides of it.

Two things hold on every surface regardless of which action the user takes:

- **Tapping the notification body opens the reminder.** A soft nag's body tap brings the app forward in the same reading dialog as an in-app reminder tap (an _alarm's_ body tap is the exception: it opens the full-screen control surface, so Done/Snooze stay one tap away once the heads-up collapses). On Android this must be a direct activity start; see the trampoline note in [`alarm-architecture.md`](alarm-architecture.md).
- **A multi-line description renders on multiple lines.** Details are authored in a multi-line textarea, so those line breaks are content: the web detail view and list previews use `pre-wrap`, the native notification uses `BigTextStyle`, the full-screen alarm renders them as-is, and the escalation email is plain text. The shared-reminder row uses those same controls. A checklist reminder's body is its still-unticked items (§1a), one per line, and depends on exactly the same thing.

The three user actions on a firing are **Done**, **Silence**, and **Snooze**. Their guaranteed effects follow. (Silence is labeled **"De-escalate"** in the UI: it only ever appears on an escalated alarm, and that's what it does; the internal action/API name remains `silence`.)

Reminder cards on Current, Upcoming, Notes, and History open a reading dialog. Reminders shared with you appear in those same views according to their firing state and schedule, once you accept the share. Until then a share or assignment someone offers you is a request: it shows at the top of Current (and of Shared with me) with Accept and Decline, arrives as an ordinary dismissible Android notification on its own "Share requests" channel, and never fires, nags or escalates for you. Known gap: that Android notification is not removed when the request is withdrawn or answered on another device; it stays in the shade until dismissed, and tapping it opens Current, where the request is gone. Settings also links to a full Shared with me list; Current does not carry a separate received-reminder section. Clicking its title, or a non-checklist note's body, opens a focused text field. Enter or blur saves a title; blur or Ctrl+Enter saves a body. Escape cancels. The write applies only that text. If someone saves a competing text edit first, the field keeps the draft and shows a conflict instead of replacing their words. Full-editor saves also detect changes made since opening and offer Load latest, which explicitly replaces the draft. Different checklist lines can save independently; live updates reach all current members. The full editor opens from the dialog footer for schedule and other definition changes.

## 1. Done: clears the reminder everywhere

Marking an occurrence done, from the alarm surface, the notification action, or the in-app reading dialog, on any device, acknowledges that occurrence and **removes it from every surface**: the alarm stops, the notification is cleared, and any sibling escalation alarm is cancelled, on every one of the user's devices.

- Server: the occurrence becomes `ACKNOWLEDGED` (terminal) and the server broadcasts a `dismiss` over WebSocket and FCM.
- Native: clears the notification and cancels both the main and `::esc` (escalation) on-device alarms; closes the full-screen alarm activity.

**Done is a two-tap confirm by default** on every _tap_ surface: the notification, the full-screen alarm, and the reading dialog opened from the app or a notification. The first tap arms the action (swapping the controls to _Confirm done_ / _Not yet_, with the alarm still ringing); only the confirm tap acknowledges. This guards a persistence-grade reminder against a stray pocket tap or misclick clearing it by accident. _Not yet_ restores the normal controls and changes nothing. (**Android Auto is the exception**: see §5: a dashboard is not a pocket, so a car Done acknowledges directly.)

**The confirmation can be turned off, per reminder and per person** (GitHub issue #44). "Confirm before marking done" on the reminder's Notifications tab is on by default; off, one tap on Done acknowledges. What it does not change:

- **Nothing about persistence.** A swiped notification still comes back, the nag still repeats and the alarm still rings until Done. Only the second tap goes.
- **It is each person's own.** It guards a person's own stray taps, so the owner's choice lives on the reminder and each share recipient's on their own grant (`ReminderShare.confirmDone`, on by default), like shade prominence. One person turning it off never makes another's Done single-tap. An assigned reminder starts from the assignee's own account default.
- **A checklist with unticked items still confirms**, whatever the setting. The confirmation is where "3 left" is said (§1a), which is the cue that catches a Done meant to close the view. Once everything is ticked, one tap completes it.
- **One tap completes one firing.** Completing a firing removes it and the next one lands under the same finger, and a newly-ringing alarm pages into view unannounced (§4b). The armed confirmation used to absorb a tap already on its way; without it, a single-tap Done is ignored for one second after another one was accepted and after an alarm page appears or changes.

The account setting "Confirm Done on new reminders" (Settings > Reminders, which the reminder editor names beside its own checkbox; `User.confirmDoneDefault`, on by default) only decides what a NEW reminder starts as: in the editor, from a connected assistant, or from an accepted assignment. It is account-wide so a reminder created anywhere starts the same way, and it never rewrites an existing reminder.

The server resolves all of this into one answer per firing for the device's user (`DeviceAlarm.confirmDone`, from `doneNeedsConfirm` in `packages/shared`), and the hosts only obey it. Absent means confirm, so an older host or server keeps the guard, as does a firing a phone has learned of from a push alone until its next sync.

Done is the terminal action: it is the persistence guarantee being satisfied. For a one-time or unscheduled reminder, confirming its only firing removes the reminder from Upcoming; the confirmed firing remains in History. A repeating reminder stays in Upcoming for its next firing.

### Undoing an accidental Done

Open a completed firing in History and choose **Undo done**. Owners and current shared members can reopen that exact firing for any reminder type. It returns to Current, resumes native notifications, and preserves its checked items and schedule. The original firing time stays intact; old snoozes and alarm escalations are cleared, and that firing's automatic alarm escalation stays silenced to avoid an immediate past-due escalation. An inherent ALARM reminder still rings. Existing email-delivery guards are retained. Notes cannot gain live firings through undo.

The request carries the completion timestamp the user saw. A delayed or repeated request cannot undo a later completion. Undo uses the canonical reminder lock and rechecks current sharing access, then refreshes participants' views and native alarms. The editor's **Schedule enabled** control only governs future scheduled firings; it is hidden for notes, remind-now definitions, and unchanged one-time schedules that have already fired. It never undoes Done.

### 1a. A checklist is ticked off, but only Done confirms it

A `TODO` (Checklist) reminder carries several items, and each firing tracks which of them it has ticked (`ReminderOccurrence.checkedItems`: per firing, so a repeating checklist starts blank each time; see `data-event-contract.md`).

Ticking every item **does not acknowledge the occurrence.** Done remains the only thing that clears a firing, for the same reason it is a two-tap confirm: a checklist is ticked _while working through it_, so auto-confirming on the last tick would let a mid-task tap end the nag. A fully-ticked list says so and points at Done rather than acting for the user. The reverse also holds: Done works at any point, whether or not every item is ticked; the ticks are a working aid, not a gate. What was actually ticked survives in History.

**A notification lists only what is left.** Ticking an item removes it from the firing's notification body: a nag is about what is still outstanding, so it does not keep repeating work already done. The server rebuilds the body from the firing's ticks on every surface that carries it (fire and escalate pushes, the downgraded nag after a Silence, the on-device alarm list at `/api/sync/occurrences`), and a tick nudges native devices to re-pull and re-post the notification silently, so the shown text keeps up. Ticking the _last_ item leaves the reminder's title with no body, which is correct: the firing is still unconfirmed, and only Done confirms it. A tick left behind by a since-deleted item hides nothing.

The escalation email is the one snapshot: it lists what was unticked at the moment it was sent, since an email cannot be revised afterwards.

**Items can be added from the reading dialog, and what they join is the definition.** Every editable checklist in that dialog carries an add row (`POST /api/reminders/:id/items`), so extending a list does not mean opening the editor: the thing a list needs most often was the thing that cost the most taps. What it adds is an _item_, and items belong to the reminder: every later firing carries it too, and every card drawing that checklist gains the row at once. It arrives **unticked**, so it also joins the body of whatever is nagging right now, exactly as an item added in the editor would, which is why the add nudges native devices to re-post, like a tick does. It touches no ticks: adding a line to a list says nothing about what was done this time, and it neither confirms nor excuses a firing. Only Done does that.

Checklist draft additions in the reading view commit when focus leaves the field or the view closes, including Back and backdrop dismissal. Whitespace-only drafts are ignored. The editor adds a row directly to its form draft, so typed text is included on Save and protected by its existing discard-changes prompt.

**An item's text can be rewritten from the reading dialog too** (`POST /api/reminders/:id/items/:itemId`): click it and type. It is the same kind of write as adding and reordering: the wording belongs to the reminder, so every later firing says the new thing and the notification body follows. The item's **id does not change**, which is what keeps a firing's ticks against the same lines: renaming changes what a line says, never which line it is.

**The order is part of the definition too, and can be changed from the reading dialog.** Drag handles appear on hover or keyboard focus on desktop and stay visible on touch screens (`POST /api/reminders/:id/items/order`), so a list can be re-ordered where it is being worked through rather than only in the editor. It moves _items_, so the new order is the one every later firing shows and the order the notification body lists them in, which is why it nudges devices to re-post, exactly as adding one does. Ticks are untouched: ids are stable, so an item carries its ticked state with it as it moves, and a reorder neither confirms nor excuses anything. With the ticked items hidden, the rows on screen are only part of the list; the ones out of sight keep their places relative to their neighbours rather than being flung to the end.

**An item can be deleted from the reading dialog.** Its X appears on hover or keyboard focus and stays visible on touch screens. Deletion removes the item from the reminder definition, clears its saved note tick, and updates live notification text (`DELETE /api/reminders/:id/items/:itemId`). An empty checklist keeps Add item available.

**A note's checklist is the exception, and only because it cannot be a firing's.** A note (§7) has no occurrences, so `ReminderOccurrence.checkedItems` has nothing to hang off; its ticks live on the reminder itself (`Reminder.checkedItems`, via `POST /api/reminders/:id/check`). That is safe here and nowhere else: the rule above exists so a _repeating_ checklist cannot inherit yesterday's ticks, and a note never repeats because it never fires. The endpoint is restricted to notes for that reason: two places holding "what is checked", with a firing to disagree with, is exactly what §1a forbids. A note's list also has no "tap Done to confirm": there is nothing to confirm.

**Hiding the ticked items is a view, and belongs to the reminder.** "Hide checked" collapses the ticked rows out of a checklist so a long list shows only what is left. The list previews also honor it. That choice is stored (`Reminder.hideCheckedItems`, via `POST /api/reminders/:id/hide-checked`) so a list stays the way the user left it, on that device and on their others.

It is per _reminder_ even though the ticks are per firing, and that is not a contradiction: ticks reset each firing, so a fresh nag starts with nothing ticked and a remembered "hidden" hides nothing until the user ticks something themselves. The reading view a notification lands on therefore still shows the whole list.

Hiding changes nothing this contract guarantees. It is presentation only: the notification body is built from the _unticked_ items either way, hiding is not ticking, and a hidden item is neither confirmed nor excused. Done still clears the firing, and only Done.

## 2. Silence: drops the alarm back to the notification it escalated from

Silence applies only to an **escalated** alarm (a `PERSISTENT` reminder that escalated; an inherent `ALARM` reminder has no Silence: it is meant to ring until done). Silencing **stops the alarm but keeps the reminder nagging** as the ordinary notification that preceded the escalation:

- The looping sound/vibration and full-screen surface stop.
- The reminder stays **`FIRED`** (unconfirmed) and continues to nag exactly as a pre-escalation notification would, including the `PERSISTENT` re-sound interval if one is set.
- It will **never escalate to an alarm again** for this firing (`escalationSilencedAt` suppresses both the server sweep and the on-device escalation alarm).
- Silence propagates to every device (WS + FCM `silence`): the native client downgrades the alarm in place.

Silence is "stop yelling, but keep reminding me." It does **not** acknowledge the reminder; only Done does that. And the reverse holds: silencing (or snoozing) an already-acknowledged occurrence is a **no-op**; a queued device action draining after an ack must never resurrect a terminal occurrence back to nagging.

## 3. Snooze: snoozes the firing (the alarm), not just a notification

Snoozing temporarily clears the firing (alarm and notification both) and re-fires it after the chosen delay. When the firing is currently an **alarm**, snooze snoozes _that_: the alarm goes away now and **rings again** when the snooze elapses (it does not silently degrade into a soft notification).

The in-app "Until" choice keeps the exact clock time selected, down to the start of that minute. Preset and custom durations start when the server handles the action. An "Until" action queued offline is rejected if its chosen time has passed before the server receives it; the firing remains active.

- Server: the occurrence becomes `SNOOZED` with `snoozedUntil`; a `dismiss` clears it from all devices now. When `snoozedUntil` passes, the sweep revives it to `FIRED` and it nags again; if its escalation threshold has already passed, it escalates (rings) again immediately, i.e. you snoozed the alarm.
- Native: cancels the current notification/alarm and re-arms the on-device alarm to fire `now + minutes`, so it still works offline. The re-armed alarm keeps the fidelity of the one snoozed: an escalated firing comes back **ringing**, not as a nag, and a snooze that outlasts a pending escalation comes back ringing too (`lib/device-alarms.ts` reads `escalatedAt`, not the `SNOOZED` status). Silence is the only thing that ends the ring for this firing.
- The escalation backstop stays anchored to the original fire, never reset by a snooze (escalation is a hard backstop, not a thing you can indefinitely defer by snoozing).

For a shared reminder, each participant has their own snooze and alarm escalation state. Snoozing clears only that person's devices. Done confirms the single shared firing and clears it for every participant. Checklist ticks and reminder edits also apply to everyone, except shade prominence, which is personal. The reading dialog uses the same Snooze, Done confirmation, and De-escalate controls for owners and shared members. Share lists the owner and members and contains the recipient's Leave action.

The reminder's covering email is sent once per firing. Its configured delay starts at the original fire, but an active snooze by any current participant postpones it until the latest group snooze ends. A person who leaves or loses access no longer affects that deadline. Done by anyone cancels the email.

Shared firings have one absolute instant. Each participant sees that instant on their own device's clock. Recurring schedule fields stay anchored to the creator's time zone, so a recipient's displayed time can shift during weeks when the two zones change daylight saving time on different dates.

An assigned reminder has only the assignee as its owner and alert recipient. They can edit, finish, and snooze it as their own reminder, or decline it by removing it. The creator receives no alarm or firing card and has a read-only status view with completion times. Repeating times use the assignee's time zone; a pending email assignment starts scheduling after that person signs in, and an assignment to an existing account starts only once they accept its request.

## 4. Multiple times / repeats are independent

A reminder with several times of day, or a repeating schedule, is treated as **independent occurrences**. The system never replaces an earlier still-pending firing with a later one:

- If the 9:00 dose is still unconfirmed when the 13:00 dose fires, **both** nag: two notifications (or alarms), each with its own Done / Silence / Snooze.
- Each must be confirmed **separately**. Confirming 13:00 does **not** clear 9:00; acking, snoozing, or silencing one occurrence affects only that occurrence.
- This holds on every surface: the in-app list (and a reminder's detail view) shows one attention card per pending occurrence, and native clients key notifications and alarms per occurrence.

This is a deliberate reversal of the old "one notification per reminder" self-collapse (`keepNewestForReminder` / the `SUPERSEDED` status), which would let confirming a later dose silently erase an un-taken earlier one: wrong for a medication-grade persistence app. `SUPERSEDED` is retained only as a legacy status on historical rows and is never assigned anymore.

### 4a. Whatever fired or nagged most recently sits on top

Where several firings are shown at once, the newest is first: in the in-app list, on a reminder's detail view (`apps/web/src/lib/firingOrder.ts`) and in the Android shade, where a nag re-stamps its post time so it rises back up. The firing that just arrived is the one the user is reacting to; an older one does not need to hold the top of the list, because staying until confirmed is what the nag is _for_.

"Newest" means `ReminderOccurrence.lastNotifiedAt`: when the server last put the firing in front of the user (the fire, a snooze revival, an escalation). It exists because `firedAt` cannot answer that question: `firedAt` is pinned to the **first** fire so the escalation backstop stays anchored there (§3), so a snooze that came back an hour ago would otherwise still sort as hours old.

The one exception is an **escalation**, which outranks recency: it is ringing an alarm right now. It is also the only firing that gets a loud card (`firingTone.ts`), so urgency is graded the same way in both places.

On Android, nagging is the step before that. A firing whose first timed follow-up goes off unconfirmed has missed its deadline. From then on it sits on its own row, outside the Unscheduled stack, with a "Nagging every 5 min" label and a nag icon in the status bar, until Done or a snooze; silencing an escalated alarm with a nag interval leaves it in this state. This does not change what nags or how often: it only makes a nagging reminder distinguishable from ones that are simply still waiting. See `alarm-architecture.md` (Notification stacks).

### 4c. A backlog larger than the Android shade

Android refuses an app's notifications past about 50 at a time. On Android, every alarm is always shown, and the newest soft nags fill what is left (40 less the alarms ringing, never fewer than 10; `ShadeBudget.kt`). The older ones are held back: not posted and not nagging, and counted on one quiet "More reminders are waiting" notification that opens the app. They are still unconfirmed: the in-app Current list shows every one, escalation still applies to them, and confirming a shown nag brings the newest held-back one into the shade, quietly, since nothing new happened to it.

Before this, a refused post looked to the next keep-alive pass like a nag that had vanished, so it was posted again; a backlog of a few hundred overdue reminders turned that into a loop that froze the app.

### 4b. Several alarms ringing at once are a queue you can move through

Independent occurrences mean several can be **ringing** at the same time; an unconfirmed 09:00 dose when the 13:00 one escalates, or two reminders simply set to the same minute. The Android full-screen surface shows all of them:

- **It says how many.** The header reads `REMINDER 2 OF 3`, with a dot per alarm beneath. A single alarm looks exactly as it always did: one dot is not information.
- **You can swipe between them**, each page carrying its own reminder and its own Done / Snooze / De-escalate. Nothing is shared between pages: acting on one affects that occurrence only, exactly as §4 requires.
- **Dealing with one brings you to the next.** Done, Snooze or De-escalate removes that page and lands on its neighbour; the surface closes only when nothing is left ringing. Confirming on another device, or from the shade, does the same thing: the page goes, the queue stays.
- **Ordered oldest-first, and it does not reshuffle.** This is a deliberate contrast with §4a: a _list_ puts the newest on top because it is being scanned, while this is being worked through, and a queue that reorders under the user's thumb loses their place. A newly-ringing alarm joins the end and pages into view: it is the thing that just happened, and it must never ring unseen. It cannot cause an accidental Done: an arriving page always shows an un-armed _Done_, so a tap already on its way arms that page rather than confirming anything (§1). Where the confirmation is off for that reminder, the same tap is ignored instead: a single-tap Done does nothing for a second after a page arrives. Waking the screen is not such an event and leaves the page alone.
- **Only one tone sounds**, and it is the newest ringing alarm's; when that one is cleared the sound falls back to the newest of what remains.

The guarantee is unchanged by any of it: each firing is still `FIRED` until its own explicit Done, and being on a page the user has not swiped to yet excuses nothing. The Windows tray app has one looping toast per alarm but no full-screen queue, and the web does not notify. This multi-alarm control surface belongs to the Android client, which schedules the alarms on the phone.

## 5. Android Auto: the same actions, on buttons, in the car

While the phone is projecting to Android Auto, the native notification is mirrored into the car, carrying its own **Done** and **Snooze** buttons. This is a **projection of the native surface, not a new outcome**: the same actions apply and converge to the same server state as everywhere else.

**Only what is happening pops up.** Starting the car is not itself an event, so a nag that was already on screen when the drive began does not announce itself in the car; what fires, nags or rings _during_ the drive does, as it happens. A ringing alarm is the exception: it is sounding right now, so it appears the moment the car connects. Nothing about this changes the guarantee: an unannounced nag is still `FIRED` and still nagging on the phone, and it is listed in full on the car screen (§5b).

**Android Auto is the sideloaded build only.** Both halves of it (the notification mirror here and the car screen in §5b) ship in the `direct` APK and not in the Play one. A car app must declare one of Auto's approved categories, and a reminder app is none of them, so the Play build opts out of Auto entirely rather than claim to be something it is not (`alarm-architecture.md`, `store-assets/play/play-readiness.md` #1b). Nothing about the guarantee changes for a Play user: the phone still nags, rings and escalates exactly as specified; it simply does not project into the car.

An Auto notification carries **two** action slots, so the car gets the two that end a nag, and De-escalate lives on the car screen (§5b) where there is room:

- **Done**: acknowledges, and it is the one surface where Done is _not_ a two-tap confirm. Two reasons, and the second outranks the first. The confirm guards against a stray pocket tap, which is not a thing that happens to a head unit; and more importantly a confirmation step **is a safety problem in a moving car**: it takes a driver's eyes back to the screen to read a question and find a second, differently-placed button. §5b settled the same point for the car screen. Nowhere else does the guard cost attention that is needed for the road, which is why nowhere else is exempt.
- **Snooze**: a fixed 10 minutes. Choosing a duration is not a driving task; the car screen offers the full range.

Tapping the card body opens the reminder **on the car screen**, not on the phone.

A continuously-looping alarm tone is not an Auto capability, so in-car an alarm is an urgent heads-up card while the real looping alarm keeps ringing on the phone. Reading or dismissing a nag in the car **never** acknowledges it. Only Done does, exactly as on every other surface. See [`alarm-architecture.md`](alarm-architecture.md) (Android Auto) for the mechanism.

> Until 2026-09-06 this surface was voice-only: the mirror disguised each nag as a chat message so that Auto would show it at all, and the driver spoke "done" or "snooze 15 minutes" to act. That rested on a misreading: Auto shows any notification extended with `CarAppExtender`, buttons and all, and the disguise is what failed Play's Auto review. Read-aloud and voice reply were messaging affordances and went with it.

## 5b. The Android Auto screen: the list, at the driver's pace

The sideloaded build also carries a car screen listing everything the device knows about: what is nagging now under **Needs attention**, the week ahead under **Coming up**, and the kept **Notes** last. It is the counterpart to the rule above (notifications carry what is happening, this carries everything else) and it is why a standing nag can stay quiet when the car starts without becoming lost.

The week and the notes are more than the device _arms_: the alarm set is everything due plus 48 hours, because each entry is an exact alarm the OS holds. So the same sync also returns a read-only **agenda** (`deviceAgendaEntrySchema`) covering seven days plus the notes, stored apart from the alarm set so nothing in it can ring, and merged in at read time with the alarm set winning wherever both describe the same firing. Head units cap how many rows a list may carry (as few as six while driving) so the screen **pages**: each fills to the cap and hands the rest to another copy of itself behind a row saying how many are behind it. Truncating with a "+N not shown" note was the old behavior, and a count of things you cannot reach is not a list.

**Opening the app on the head unit shows the backlog as notifications too.** Connecting stays quiet (projecting is not a request) but opening Persistent in the car is an explicit one, so every unconfirmed nag gains its car form at that moment and lands in the car's own notification list, each carrying its own Done and Snooze (§5). The request expires with the drive: a later connection is quiet again.

Opening a reminder there shows its full body (its **unticked** items, as everywhere) and offers **Done** and **Snooze**, plus **De-escalate** when an escalation is actually ringing. Same three actions, same server state, same guarantee: only Done clears a firing. Done sits one screen in from the list rather than on the list itself: the deliberateness the phone gets from its two-tap confirm, without asking a driver to read a confirmation. That is the same reasoning the car _notification's_ Done relies on (§5), and this screen is where **De-escalate** lives, since a notification has only two action slots. A reminder that has not fired yet offers no actions, exactly as it has no notification to act on.

The Play build ships neither this screen (Android Auto has no app category a reminder app can honestly claim) nor the notification mirror of §5: it carries no Android Auto integration at all.

The Linux desktop host follows the same session-bound outcomes, with Snooze opening the existing web picker and freedesktop notifications controlled by the desktop daemon. See [`linux-desktop-architecture.md`](linux-desktop-architecture.md).

## 5a. Windows tray app: session-bound persistence on a toast

The Windows tray app (`apps/desktop`) can optionally keep a Windows notification active for each occurrence. It is a **projection of the same outcome, not a new one**. The server computes the display-ready device alarm contract, and Windows presents that result without learning reminder or escalation rules.

Its persistence is explicitly session-bound. Reminders return after dismissal, configured nags re-alert, and alarm audio loops while the PC is awake and the tray process is running. Startup, reconnect and periodic recovery bring back anything still active once the server is reachable. It does not schedule exact wake alarms, so it cannot guarantee a new alert while the app is exited or the PC remains asleep or shut down. Android schedules alarms on the phone, including offline.

Within that limit it holds the contract:

- **One toast per occurrence**, never per reminder (§4). Toasts are tagged by occurrence id, so an unconfirmed 09:00 dose is not replaced by the 13:00 one.
- **Done is still a two-tap confirm** (§1). A toast button cannot ask a question, so the first Done replaces the toast with a "Mark this done?" variant carrying Confirm / Not yet; only Confirm acknowledges, and Not yet restores the original and changes nothing. This is the _mechanism_ differing, not the rule. A reminder whose confirmation this person turned off acknowledges on the first Done, as on every other surface, with the same one-second double-click guard.
- **Snooze** is a picker on the toast itself, spanning the same range as every other surface (5 min → 1 day); the app setting only chooses which one starts selected. A single fixed duration hidden in settings is not the same feature: snoozing is a choice about when to be asked again. It is a **five-item subset** of `SNOOZE_PRESETS`, not the whole list, because Windows allows a toast combo box five items and throws on the sixth; the app's own Snooze offers all seven, one click away. The settings picker offers exactly the five, so it can never start a toast on a duration the toast does not carry.
- **Body tap opens the reminder**, as on every other soft-nag surface.
- **A `dismiss` from any device clears it**, so confirming on the phone removes the desktop toast.
- **Soft notifications return after dismissal.** Windows uses its Default scenario, so the popup retracts automatically while the item remains in Notification Center. The host verifies that the occurrence is still present; a configured nag interval re-presents it with sound.
- **Alarm reminders and escalations loop Windows alarm audio.** Windows uses its Alarm scenario until the user chooses Done, Snooze, or De-escalate.
- **Every Windows notification requests High priority.** This is the strongest per-notification hint exposed by the Windows App SDK. It does not override the user's app-wide Top, High, or Normal choice in Windows Settings.
- **De-escalate appears only when the server says the alarm is an escalation.** It stops the loop, returns the occurrence to its soft notification, and does not mark it done.
- **A rejected action leaves the toast up.** The server decides whether an ack or snooze or silence is allowed; a refusal is reported rather than papered over, because clearing the toast would claim something was done.

The toast shows the server-formatted notification body, including the still unticked checklist items. The host deliberately holds no formatting copy. See [`desktop-architecture.md`](desktop-architecture.md).

> Consequence to keep in mind: a reminder a user ignores across several scheduled times will accumulate one pending occurrence per missed time (each must be cleared). That is intended: the app's job is to not let any single firing be forgotten. The smallest repeat granularity is per-time-of-day (there is no sub-hour auto-repeat), so this does not produce runaway stacks; within a single firing, re-nagging is the re-sound interval, not new occurrences.

## 5c. macOS app: notification center, Persistent style

The macOS app (`apps/electron-desktop`, Mac App Store only) is the same Electron host as Linux with the same session-bound limit as §5a: it alerts while the Mac is awake and the app is running, and schedules nothing offline. Its notifications go through the macOS notification center, which owns how long they stay on screen.

Observed on macOS 26.6.2 (M1, development build signed with the Apple Development identity, 2026-12-11):

- **The user's alert style decides persistence.** With **Persistent** (System Settings > Notifications), a notification stays on screen until acted on. With **Temporary** (banners) it slides into Notification Center after a few seconds and macOS tells the app nothing, so it does not come back on its own. The Mac App Store package is to ask for Persistent as the default style; that package does not exist yet.
- **A slid-away banner returns only on the reminder's nag interval** (a decision, not a limitation): the interval re-posts it with sound. A reminder with no nag interval waits in Notification Center until opened.
- **Closing a notification brings it back** after five seconds, as on Linux.
- **Buttons sit under Options.** macOS shows several actions as one Options menu (Snooze, Done, De-escalate when the server allows it); the body opens the reminder.
- **Done is still two-step** (§1): the first Done re-posts the notification as "Mark this done?" with Not yet / Confirm done.
- **Alarm reminders and escalations loop the app's own alarm sound** until Done, Snooze or De-escalate; a soft nag plays the system sound once.
- **The menu bar names what is ringing.** While an alarm rings, the menu-bar icon shows the newest ringing reminder's title (with a count of any others), because macOS stacks the app's notifications and hides which one is the alarm. Clicking the icon opens the window; right-click or Control-click opens its menu.
- **Notifications turned off for the app** make macOS refuse every delivery. The app turns its notifications off and says where to allow them, rather than retrying.

## 5d. Desktop apps leave reminders with no due date in the tray

A reminder with no due date nags as a notification and nothing more: it cannot be an alarm and cannot escalate, by email or to an alarm, because it has no deadline to miss. The shared input schema refuses both, and the editor stops offering them once When is Now.

On Windows, Linux and macOS, a reminder with no due date (kind `none`; the device alarm's `unscheduled` flag) never becomes a system notification, and neither does its escalation. It is one click away in the tray or menu-bar app, which lists it under Current until it is done, so a notification would only sit in the way. The host drops it from the server projection before presenting anything; a reminder that gains a due date is notified normally from then on.

Android keeps these in its quiet Unscheduled stack (`alarm-architecture.md`, Notification stacks): on a phone the notification shade is the way into the app, not a duplicate of it.

Everything scheduled keeps the desktop contract above: it appears when due and stays (§5a, §5c); closed or slid away, it comes back silently; only its nag interval or an escalation sounds again.

## 6. Editing a reminder never silently clears an unconfirmed firing

Changing the nag interval also applies to an already-active Android notification once the edit syncs to the phone. The old timer is cancelled and the next nag waits the full new interval, without sounding when the edit arrives. Turning off the interval stops timed follow-ups but leaves the unconfirmed notification present. Routine syncs do not postpone a nag when the interval is unchanged.

Rescheduling is not a way to make a nag go away. Editing a reminder drops its not-yet-fired (`PENDING`) occurrences and re-materializes from the new schedule, but an occurrence that has already **fired and not been confirmed survives the edit**: §1 still holds, and only Done ends it. A reminder whose 09:00 dose is unconfirmed keeps nagging about that dose even if you retime it to 10:00.

The user can still choose to end it in the same step. Saving a schedule change while a firing is pending asks "Clear the old notification?" (GitHub issue #40, `ClearPendingDialog`). Keep, the default, saves and leaves the firing for Done; Clear saves and then confirms the firing, the same acknowledgement as the Clear on a leftover firing below, so it is recorded in History. Nothing is asked when only the wording changed, when the edit retires the firing anyway (`scheduleTransition`), or when it takes the schedule away: the pending firing is then the reminder's only one, so clearing it would end the reminder (`offersToClearPending`). A one-off moved to a later time stays on Upcoming after its old firing is cleared or done.

The visible consequence: move a reminder's start date into the future while an earlier firing is unconfirmed, and that firing keeps nagging against a schedule that no longer contains its date. That is intended, but "Due" describes it badly: the reminder now claims to start next week, yet something is due today. So the UI tells the two apart (`isOutsideReminderWindow`, `apps/web/src/lib/occurrenceSchedule.ts`): a firing whose date falls outside the reminder's current start/end window is labelled **Unconfirmed** rather than Due, carries a line explaining it fired before the reschedule, and offers **Clear** in place of Done. It still takes the same two-tap confirm and the same acknowledge; only the wording changes, because calling it "Done" would claim the user completed something the reminder has moved on from.

An **unscheduled** reminder's firing (kind `none`) has the same problem: it happened because the user asked to be reminded, not because a time arrived, so "Due" claims a deadline that never existed. It is handled the opposite way, though: it gets **no status chip at all** (`FiringStatusChip` returns nothing). An unscheduled firing has no second state to be in (it is either nagging, which the card's own Done/Snooze already say, or confirmed and gone) so a chip there is a constant, and labelling it "Unconfirmed" reads as a warning about a reminder doing exactly what was asked. It keeps **Done** (not Clear): the user did ask for it, so there is something to have done. A snoozed or escalated unscheduled firing still shows its real status chip; only the `FIRED` case is the constant.

Unscheduled and orphaned never overlap: an unscheduled reminder is excluded from the orphan test outright, because its `startDate` is a bare record of when it was last saved, not a window a firing can fall outside of. Comparing against it anyway is how a reminder that had _just_ been made unscheduled described its brand-new firing as a leftover from before a reschedule, and offered Clear for something the user had only asked for a moment earlier.

Urgency in the UI is graded to match: only a **ringing** firing gets a filled, loud card, whether it escalated or is an Alarm reminder that is due; the latter is labelled **Ringing** rather than Due, so the one making noise is easy to find. An ordinary due reminder is outlined, and the orphaned and unscheduled cases are quieter still (`apps/web/src/lib/firingTone.ts`, shared by the list and the detail view). None of this changes what the firing _is_: every one of them still nags until confirmed; only how hard it shouts.

The comparison is deliberately by **date, not time of day**: retiming a reminder whose dose is still unconfirmed must keep that dose nagging, because the day it belongs to is still covered.

**The first exception** is a reminder that had no schedule at all (kind `none`; see `.agents/guides/reminder-model.md`). Its single firing is an artifact of being unscheduled, not a commitment to a date, so giving it a real schedule retires that firing instead of leaving it behind.

**The second is turning a reminder into a note** (kind `never`: a reminder that never fires; see §7). Here the firings _were_ real, and they are still retired: dropped and dismissed on every device, exactly as deleting the reminder does. The user has said this thing does not remind, and a nag left behind would contradict the mode they just chose, on a card whose own reminder now reads "Never fires". Every other reschedule can point at a later firing to carry the obligation forward to; this one cannot, because there is no later firing. Done is still available right up until the edit, and what was already confirmed stays in History.

Going the other way (**taking a reminder's schedule away**) is not an exception: whatever its schedule left unconfirmed keeps nagging, because those firings were real. It follows that the reminder does _not_ also get the "remind me about this" firing an unscheduled reminder normally gets; it is already in front of the user, and a second one would be indistinguishable from the first, since an unscheduled firing has no time of day to tell them apart. The immediate firing appears only when nothing is left nagging.

## 7. A note opts out of all of it

A reminder whose schedule kind is **`never`** is a **note**: something kept in the app to read, not to be reminded of. It is the one reminder this entire contract does not apply to, because it never produces an occurrence, and every guarantee above is a guarantee about an occurrence.

- It **never fires**, so it never nags, never escalates, never emails a contact, and never needs confirming. There is nothing to Done, Silence or Snooze.
- It therefore **never appears as a firing**: no attention card, no notification, nothing in any shade on any device. Notes are listed all the same, on a **tab of their own** that the bar offers only while at least one note exists: a note is opt-in, and an empty tab would spend a fifth of a phone's nav bar on a feature the account doesn't use. They sat at the foot of Current until there were enough of them to be in the way: Current answers "is anything waiting on me?", and nothing on this list ever is. In the car they are listed too, in their own section and with nothing to act on (§5b).
- Materialization deliberately expands nothing for it, exactly as for `none` (`isTimeless`), so no timer can start it firing later.
- Escalation is rejected at the boundary rather than stored and ignored: a note cannot be escalated to an alarm or emailed to a nominated contact, because nothing about it can ever go unanswered.
- It is a note, not a _type_: a `TODO` note is a kept checklist, a `MEDICATION` note is a dose reference. Its checklist is ticked and extended like any other; the ticks just live on the reminder, since there is no firing for them to belong to (§1a).

Pausing (`active: false`) is not the same thing and does not overlap: a paused reminder is one that _would_ fire, held; a note is one that would not. That is why the editor tells a note "Never fires, kept as a note" rather than offering "won't fire until you turn it on", which a note would never honour.

Notes are reachable in both directions. Giving a note a real schedule (or "Remind me now") makes it an ordinary reminder from that moment, and the settings it kept while it was a note (the repeat, the escalation) come back with it. Turning a firing reminder into a note retires whatever it left nagging (§6).

## Calls on Android

During phone calls and voice/video calls reported by Android's communication audio mode, reminders appear quietly in the notification shade. Alarms do not sound, vibrate, show a heads-up banner or automatically open their full-screen surface. An alarm already ringing pauses when a call starts. Any alarm not handled through Done, Snooze, De-escalate or another device resumes when the call ends. Deferred alarms remain independent, including multiple alarms and offline escalations.

Only alarms move for a call: each waits on a quiet "Alarms during calls" channel and returns to the alarm channel when the call ends. Notification-level reminders keep their place, section and stack, because they already make no sound and no vibration during a call. One that first appears or nags during the call is posted without its banner, and shows that banner once the call ends. Reminders that were already waiting before the call are not touched at either end, so a brief audio-mode switch by another app (a voice note, say) changes nothing in the shade. Moving every reminder on each switch used to make the whole shade blink. Call apps that do not report communication mode cannot be detected. Denying notification permission hides the waiting notification, but does not permit the alarm to interrupt the call.

Call deferral device checks (both locked and unlocked):

- Start a phone call, then fire a full alarm and an escalation. Both must remain quiet shade notifications with no automatic alarm surface. End the call and check that both resume and appear in the alarm queue.
- Repeat in a voice/video call app that reports communication mode.
- During a call, confirm Done on one waiting alarm and Snooze another. Neither may resume at call-end; the snoozed alarm must fire at its new due time.
- De-escalate a waiting escalation, and dismiss another from a second device. Neither may return as an alarm when the call ends.
- Start a call while an alarm is ringing. Sound and vibration must stop, the alarm surface must close, and the alarm must resume after the call.
- Restart the process during a call with several waiting alarms, including an offline escalation. Check recovery preserves the full specs and actions.
- Deny notification permission and repeat. No alarm surface or sound may interrupt the call; the alarm must present normally after communication ends (or, without "display over other apps" as well, when Persistent is next opened).
- With two notification-level reminders already waiting, record and send a voice note in a messaging app. Neither may disappear, move or pop a heads-up banner, during the voice note or after it. Then let one reminder fire during a call: it appears without a banner, and it alone gets its banner when the call ends.
- With minimized reminders waiting, start and end a call. They must stay in the minimized stack throughout.

## Alarms with nothing to show them on Android

An alarm never rings with nothing on screen to identify and stop it. When Persistent has neither notification permission nor "display over other apps" (Android 15 and later), Android gives a ringing alarm no notification and no way to open its alarm screen while the app is in the background. Such an alarm waits silently instead of ringing, and the app's red permissions banner says what is missing. It rings, with its alarm screen, as soon as Persistent is opened; leaving that screen without Done or Snooze (Home, Recents or the power button) makes it wait silently again. Before this, it rang indefinitely with no way to stop it short of finding the app.

Device checks (Android 15 or later, with notifications and "display over other apps" both denied):

- Fire an alarm with Persistent in the background. Nothing may sound or appear.
- Open Persistent. The alarm must ring with its alarm screen; Done must stop it.
- Fire another, open Persistent, then press Home on the alarm screen. The ringing must stop; opening Persistent again must bring the alarm screen back, ringing.
- Allow notifications while one waits, then return to Persistent. It must ring with its notification.
- With reminders waiting, start a call, restart the app process during it, then end the call. Every reminder must return to its normal place in the shade, quietly.

## Signing out ends it on that device

Persistence belongs to the account a device is signed in to. Signing out clears that device's reminders and alarms, and nothing the account does afterwards shows, nags or rings there: not a firing, an escalation or a share request. A phone signed in to a different account shows only that account's reminders. Signing out also takes the phone off the account's push delivery, so the server stops sending to it; a phone that signed out while offline is protected by the app itself until the server hears of it. A phone that goes a week without reaching the server is signed out the same way. The other devices on the account are unaffected. The mechanism is in [alarm architecture](alarm-architecture.md#native-delivery-channels).

Device check: sign the phone in to a test account, sign it out, then let a reminder on that account fire from another device. The phone shows and rings nothing, while a reminder on the account it is then signed in to still rings.
