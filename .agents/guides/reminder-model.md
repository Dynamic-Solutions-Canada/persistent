# Reminder model

Read when: changing reminder types, checklists, notes, schedule transitions, the occurrence lifecycle, or notification content.
Governs: `apps/api/src/**`, `packages/shared/src/reminders*`, `apps/web/src/**`, `apps/mobile/android-plugin/**`

This guide condenses the reminder invariants that span the API, web, mobile, and shared package. The detailed user-facing guarantee lives in `docs/notification-behavior.md`; delivery mechanics live in `docs/alarm-architecture.md`; canonical schemas live in `packages/shared/src/reminders.ts`.

## Types and checklist ownership

A reminder's `type` (`NONE`, `TODO`, or `MEDICATION`) selects the extra fields in `typeData`. All three types are available in the editor.

A `TODO` owns its checklist item definitions, while an occurrence owns which items are checked. Each repeating firing therefore starts blank. Notification content includes only unticked items. Checking every item does not acknowledge the occurrence; only Done does.

Checklist item additions, deletions, reordering, and renames update the reminder definition and future firings. Additions arrive unticked; deletions discard saved note ticks; ranking-based reorder must not drop a concurrent item; renames retain item identity. These writes also update live notification content. Full-editor saves compare the opening server version; focused text edits compare the original field/item text under the canonical reminder lock. Conflicts return 409; different item edits preserve one another. Presentation and ticks do not advance the definition version.

A note is the exception because it has no occurrences. Its checked item IDs live on `Reminder.checkedItems`, and the server clears them when it gains a schedule. `Reminder.hideCheckedItems` is presentation state, stored on the reminder so it follows the user across devices; it never changes notification content or the persistence guarantee.

`Reminder.confirmDone` is whether the owner's Done asks "Confirm done / Not yet" first (on by default). A share recipient's own choice is `ReminderShare.confirmDone`, and `User.confirmDoneDefault` is what a new reminder starts as when its creator states no choice. Read the setting through `doneNeedsConfirm` in `packages/shared`, never the column: a checklist with unticked items always confirms. The rules are in `docs/notification-behavior.md` §1. When a response returns a reminder to a caller who may be a share member, serialize it with `toReminderForActor` (`apps/api/src/lib/share-access.ts`), which puts that person's own shade prominence and Done confirmation on it; a bare `toReminder` hands a member the owner's.

## Repeat rules

The editor's Repeat row offers No repeat, Daily, Weekly, Monthly and Yearly, and each repeating kind takes an "every N" count (`Schedule.every`, absent meaning 1, capped per kind by `EVERY_MAX`) instead of more buttons (GitHub issue #43). Every cycle counts from `startDate`: every N days from that day and every N years on its month and day. Every N weeks and months count from the week or month holding the first chosen day on or after it, so a reminder made after this week's or month's chosen day has passed does not wait a whole extra cycle. Weeks begin on `weekStart`, the editor's locale week start saved with the reminder, because the server has no locale. A day a month or year lacks (the 31st, Feb 29) is skipped, never clamped, and the editor says so. The legacy `interval` and `custom` kinds stay readable and fire as before, but the editor opens them as Daily and Weekly and saves them in that form.

Which calendar days fire is decided once, by `scheduleDays` in `packages/shared/src/schedule-days.ts`. The server's `expandSchedule` and the editor's next-fire preview both use it and place the times of day in the account's time zone (the preview through `apps/web/src/lib/zonedTime.ts`), so the two cannot disagree about a day or an instant. Change the rules there, never in either caller.

## Occurrences and schedules

A live obligation is an occurrence that is `FIRED` and not yet `ACKNOWLEDGED`. Each `ReminderOccurrence` is independent. A later firing never suppresses an older unacknowledged one, and acknowledging one occurrence never clears another. `SUPERSEDED` is legacy-only and must not be produced. A device rings a firing at its scheduled minute, up to 30 seconds before the server tick marks it `FIRED`, so Done, snooze and checklist ticks all accept a firing that is due but still `PENDING` and stamp it fired at `scheduledFor`; a snooze or tick then announces the firing as the tick would (a snooze leaves out the person snoozing), since the tick skips it (`occurrence-action-rules.ts`, `docs/data-event-contract.md`). The explicit Undo done History action may restore an acknowledged occurrence to FIRED after checking the completion timestamp and current ownership/share access. It preserves checked items and scheduledFor, clears snoozes and old alarm escalation, and suppresses further automatic alarm escalation for every current member on that firing. Assigned progress is recalculated from the remaining acknowledged occurrences. Notes cannot acquire live occurrences through undo.

Shared reminders keep creator-owned firings and give every participant edit and completion access. Members use the same reading-view checklist and firing actions as owners. Snooze, de-escalation, shade prominence and the Done confirmation are personal; checklist progress and Done are shared. Sharing with an existing account sends a request (`ShareRequest`) that grants nothing until accepted; an assignment to one waits in `REQUESTED` the same way. Every current member can invite another person. Only the owner or original inviter may remove that person's access; leaving removes only the caller's grant. Assigned reminders instead belong to one assignee. Their creator has a separate read-only progress record and receives no firing alerts. For a pending email invitation, create and schedule the reminder only after verified sign-in establishes the assignee and their time zone.

Reminders and notes are made in separate editors and never convert into each other in the app. The reminder editor's When choice maps to two schedule states, and the note editor (New note on the Notes tab: title plus text or a checklist, no schedule, notification, escalation or assigning) saves the third:

- `none`: Remind me now. Create exactly one immediate firing when the user asks for this state. `materializeReminder` must never expand it, or the scheduler would recreate a completed reminder every five minutes. Once that firing is acknowledged, the reminder leaves Upcoming and its firing stays in History. It nags as a notification only: `reminderInputSchema` refuses ALARM persistence and every escalation on it (no deadline to miss), the editor hides those controls, and the desktop hosts never notify it (`notification-behavior.md` §5d).
- A dated schedule: materialize occurrences through the scheduler. A one-time (`once`) or repeating schedule fires each date and clock time once: every firing records its slot (`localSlot`), so moving the account to another zone, which shifts the instant, cannot fire the same date and time again.
- `never`: a note, from the note editor only. It has no occurrences, cannot nag or escalate, and belongs on the Notes surface rather than Current or Upcoming. The server still accepts schedule changes into and out of `never` (`scheduleTransition`) for older clients, but the app no longer offers them.

`none` and `never` are the two timeless kinds recognized by `isTimeless`. `startDate` on `none` only records when that state was saved; it is not a window.

`scheduleTransition` owns the special transitions:

- Gaining a real schedule retires the immediate firing created by `none`.
- Becoming a note retires every live firing.
- Losing a real schedule creates an immediate firing unless one is already live.

Edits between real schedules and edits that remain `none` never clear an unconfirmed firing on their own. When the schedule changes and something is still pending, the editor asks whether to clear it too (GitHub issue #40); choosing Clear confirms each pending firing after the save, the same acknowledgement as the **Clear** a leftover firing offers, so it is recorded in History. It asks only when the new schedule is still a real one and `scheduleTransition` (shared, `packages/shared/src/schedule-transition.ts`) does not retire them anyway (`offersToClearPending` in the editor's `formState.ts`): taking the schedule away leaves the pending firing as the reminder's only one. See `docs/notification-behavior.md` for the Done, silence, snooze, reschedule, and orphaned-occurrence contract.

## AI assistant attribution

An AI assistant acts through the same reminder operations as the app (`apps/api/src/lib/reminder-operations/`), so every invariant above holds for it. Two fields record what it did, by the assistant's name copied at the time: `Reminder.createdByAgent` ("Added by" in the reading view) and `ReminderOccurrence.acknowledgedByAgent` ("Completed by" in History), which Undo done clears. An assistant may change whatever the user may, including shared and assigned reminders; see `docs/agent-access-architecture.md`.
