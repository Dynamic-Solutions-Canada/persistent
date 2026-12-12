/**
 * Keeps the reminder a link asked for through the page's own update reload.
 *
 * A notification click on a sleeping desktop flyout or a backgrounded phone app does two things at
 * once: it opens the reminder, and it wakes the page, which then checks for a new web build. After
 * a deploy that check reloads the page a moment later. `ReminderDialogLink` has already replaced
 * the reminder's URL with `/` by then, because the dialog is state rather than a route, so the
 * reload used to leave only the list.
 *
 * The reminder is held here while its dialog is open, and `reloadKeepingLinkedReminder` puts its URL
 * back just before the reload, so the new page opens it exactly as the link did.
 *
 * Module state rather than storage on purpose: only a reload this page starts itself may reopen the
 * reminder, never a later visit or the tray's Reload.
 */
let linkedReminderId: string | null = null

/** Hold the reminder a link has just opened. */
export function holdLinkedReminder(id: string): void {
  linkedReminderId = id
}

/** Forget it: its dialog closed, or another one took its place. */
export function releaseLinkedReminder(): void {
  linkedReminderId = null
}

/**
 * Run `reload`, first pointing the current history entry at the held reminder so the new page opens
 * it. With no linked reminder open, this is a plain reload. The old entry's state is dropped with
 * its URL: it names dialogs that belong to the page being replaced.
 */
export function reloadKeepingLinkedReminder(reload: () => void): void {
  if (linkedReminderId !== null) {
    window.history.replaceState(
      null,
      '',
      `/reminders/${encodeURIComponent(linkedReminderId)}`,
    )
  }

  reload()
}
