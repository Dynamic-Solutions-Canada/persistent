/**
 * Focused text fields and keeping them visible inside a scrolling dialog body.
 *
 * Owns three things: what counts as "a field the on-screen keyboard is typing
 * into", whether the keyboard is up, and the reveal that keeps that field visible
 * when it would otherwise sit under the keyboard or under actions pinned to the
 * bottom of its scroll box.
 *
 * The reveal exists because the browser's own scroll-to-focus knows nothing about
 * `position: sticky` actions. A dialog that pins Save and Cancel to the bottom of
 * its scrolling body (the reminder editor) let the browser scroll a focused field
 * to the bottom edge of that body, which is exactly where the actions are drawn.
 * On Android, where the WebView shrinks to make room for the keyboard, the field
 * ended up hidden behind them.
 */
import { useEffect, useState, type RefObject } from 'react'

/**
 * Marks an element pinned to the bottom of a scrolling body (`position: sticky;
 * bottom: ...`). A field revealed inside that body is kept above it.
 */
export const PINNED_FOOTER_ATTRIBUTE = 'data-pinned-footer'

/** Breathing room kept between a revealed field and whatever bounds it, in CSS px. */
const REVEAL_GAP = 8

/**
 * The focused element if it takes typed text, else null. An on-screen keyboard
 * can only be up while one of these has focus.
 */
export function focusedTextField(): HTMLElement | null {
  const element = document.activeElement as HTMLElement | null
  if (!element) {
    return null
  }

  const typeable =
    element.tagName === 'INPUT' ||
    element.tagName === 'TEXTAREA' ||
    element.isContentEditable
  return typeable ? element : null
}

/**
 * Scroll `scroller` so the focused text field inside it is fully visible: below
 * the scroll box's top, and above the lowest of the box's bottom, the visual
 * viewport's bottom (the keyboard) and the top of a pinned footer.
 *
 * Does nothing when no text field inside `scroller` has focus, or when the field
 * is the pinned footer's own. A field taller than the visible band is aligned
 * by its top, which is where typing starts.
 */
export function revealFocusedField(scroller: HTMLElement): void {
  const field = focusedTextField()
  if (!field || !scroller.contains(field)) {
    return
  }

  // A field in the pinned footer is drawn in place; scrolling cannot move it.
  const footer = scroller.querySelector<HTMLElement>(
    `[${PINNED_FOOTER_ATTRIBUTE}]`,
  )
  if (footer?.contains(field)) {
    return
  }

  // The band the field must fit in, in viewport coordinates.
  const box = scroller.getBoundingClientRect()
  const viewport = window.visualViewport
  const viewportTop = viewport ? viewport.offsetTop : 0
  const viewportBottom = viewport
    ? viewport.offsetTop + viewport.height
    : window.innerHeight
  const top = Math.max(box.top, viewportTop)
  let bottom = Math.min(box.bottom, viewportBottom)
  if (footer) {
    bottom = Math.min(bottom, footer.getBoundingClientRect().top)
  }

  // Scroll by the overlap, preferring the top edge when both cannot fit.
  const rect = field.getBoundingClientRect()
  const tooTall = rect.height + REVEAL_GAP * 2 > bottom - top
  if (rect.top - REVEAL_GAP < top || tooTall) {
    scroller.scrollTop -= top - (rect.top - REVEAL_GAP)
    return
  }
  if (rect.bottom + REVEAL_GAP > bottom) {
    scroller.scrollTop += rect.bottom + REVEAL_GAP - bottom
  }
}

/**
 * Keep the focused text field inside `scrollerRef` visible as focus moves and as
 * the viewport changes size (the keyboard opening or closing, a rotation, a
 * resized desktop window).
 *
 * The reveal runs a frame after each event, once the layout has settled; a
 * resize with nothing typeable focused is a no-op, so a window that merely gets
 * smaller is left alone.
 */
export function useFocusedFieldInView(
  scrollerRef: RefObject<HTMLElement | null>,
  enabled = true,
): void {
  useEffect(() => {
    if (!enabled) {
      return
    }

    let frame = 0
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const scroller = scrollerRef.current
        if (scroller) {
          revealFocusedField(scroller)
        }
      })
    }

    const viewport = window.visualViewport
    document.addEventListener('focusin', schedule)
    viewport?.addEventListener('resize', schedule)
    window.addEventListener('resize', schedule)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('focusin', schedule)
      viewport?.removeEventListener('resize', schedule)
      window.removeEventListener('resize', schedule)
    }
  }, [scrollerRef, enabled])
}

/**
 * True while the on-screen keyboard is up. `BottomNav` hides then, so the keyboard
 * doesn't push it up over the content, and the reminder editor un-pins its actions.
 *
 * Height is compared against a running maximum rather than a fixed number, since
 * there is no portable way to ask how tall the viewport "should" be. That baseline
 * only ever grew, which is correct on a phone (the viewport has one full height)
 * and wrong everywhere else: **the Windows flyout can be dragged to resize**, and
 * its WebView is suspended and resumed rather than reloaded. Shrink the window by
 * more than the threshold, or catch one odd measurement while it is being sized,
 * and the bar was hidden for the life of the page with no keyboard anywhere near
 * it. That is the "no tab bar at the bottom" state, and it stuck because nothing
 * ever lowered the baseline.
 *
 * The focus check is what bounds it: with nothing typeable focused there is no
 * keyboard, so treat the current height as the new truth instead of evidence of
 * one. It stays a *guard* on the viewport measurement rather than replacing it,
 * because the original reason for measuring still holds: the keyboard can close
 * while the input keeps focus, and the bar has to come back for that too.
 */
export function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const vv = window.visualViewport
    let baseline = vv?.height ?? window.innerHeight
    const measure = () => {
      const h = vv?.height ?? window.innerHeight
      // An on-screen keyboard can only be up if something typeable has focus.
      if (focusedTextField() === null) {
        // Re-baseline: this height is the window's real size, not a keyboard.
        baseline = h
        setOpen(false)
        return
      }
      baseline = Math.max(baseline, h)
      setOpen(baseline - h > 150)
    }
    measure()
    vv?.addEventListener('resize', measure)
    window.addEventListener('resize', measure)
    window.addEventListener('orientationchange', measure)
    // Focus changes decide which branch above applies, so they have to re-measure
    // too, otherwise blurring an input leaves the bar hidden until the next resize.
    // They measure a frame later: moving from one field to the next blurs the
    // first while nothing has focus yet, and measuring then would re-baseline to
    // the keyboard-shortened height and report the keyboard closed.
    let frame = 0
    const measureAfterFocus = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(measure)
    }
    document.addEventListener('focusin', measureAfterFocus)
    document.addEventListener('focusout', measureAfterFocus)
    return () => {
      cancelAnimationFrame(frame)
      vv?.removeEventListener('resize', measure)
      window.removeEventListener('resize', measure)
      window.removeEventListener('orientationchange', measure)
      document.removeEventListener('focusin', measureAfterFocus)
      document.removeEventListener('focusout', measureAfterFocus)
    }
  }, [])
  return open
}
