/**
 * Moving the one hosted view between the sign-in window and the flyout without reloading it.
 *
 * The order matters. Electron can leave a page blank for good, loaded but with its renderer
 * no longer asked for frames, when its window is hidden and another is shown around the move:
 * the page becomes hidden and visible again faster than Chromium settles. Only a reload
 * brings it back, which would lose the page's state. Seen on Linux with Electron 44.7.0 to
 * 45.7.0, in a fixture without this app's code too; not reported upstream yet. A related case
 * was https://github.com/electron/electron/pull/52844, which those versions already include.
 *
 * So Linux shows the new window, with the view in it, before hiding the old one, and the page
 * is never hidden on the way. `docs/notes/linux-desktop-verification.md` has the counts.
 */

/** The steps of a move, each done at once; `HostedWindow` supplies them. */
export interface ViewMove {
  /** Take the view out of the window that holds it. */
  detach(): void
  /** Hide that window. */
  hidePrevious(): void
  /** Make the other window current and put the view in it, laid out. */
  attach(): void
  /** Show the window that now holds the view, or leave it hidden if the previous one was. */
  present(): void
}

/**
 * Run a move in the order the platform needs.
 *
 * @param previousHiddenLast hide the previous window only after the new one is shown; see
 *   `HostPlatform.hidesPreviousWindowLast`.
 */
export function moveView(move: ViewMove, previousHiddenLast: boolean): void {
  move.detach()
  if (!previousHiddenLast) move.hidePrevious()
  move.attach()
  move.present()
  if (previousHiddenLast) move.hidePrevious()
}
