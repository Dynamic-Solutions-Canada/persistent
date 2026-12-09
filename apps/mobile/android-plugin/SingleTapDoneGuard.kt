package ca.persistent.app.alarm

/**
 * The guard on a Done that completes on its FIRST tap, for a reminder whose owner
 * turned the "Confirm done" step off (`AlarmSpec.confirmDone`,
 * `docs/notification-behavior.md` §1).
 *
 * The two-tap confirm absorbed a tap that was already on its way when the control
 * under the finger changed: it could only arm the new control, never complete it.
 * Without the confirm that protection has to come from time instead. A single-tap
 * Done is ignored for [GUARD_MS] after either of:
 *
 * - **a Done control appearing or moving** ([surfaceChanged]): a new alarm paging
 *   into the full-screen surface, or the next one sliding into place;
 * - **another single-tap Done being accepted** ([accept]): completing a firing
 *   removes its row or page, and the next one lands under the same finger, so a
 *   double tap would complete two firings, the second unseen.
 *
 * Long enough to swallow a double tap, short enough to go unnoticed when working
 * through a queue on purpose. The web's action row guards the same way
 * (`OccurrenceActions.tsx`).
 *
 * One window for every surface, deliberately: the shade and the full-screen
 * surface show the same firings, so a tap that was meant for one is just as stray
 * on the other. Times are a monotonic clock's (`SystemClock.elapsedRealtime`),
 * passed in so this stays plain Kotlin the JVM tests can drive.
 */
object SingleTapDoneGuard {
    /** How long a single-tap Done is ignored after either trigger above. */
    const val GUARD_MS = 1000L

    /** The instant before which a single-tap Done is ignored. */
    private var blockedUntilMs = 0L

    /** A Done control just appeared or moved; taps already on their way must not land on it. */
    @Synchronized
    fun surfaceChanged(nowMs: Long) {
        blockedUntilMs = nowMs + GUARD_MS
    }

    /**
     * Whether a single-tap Done at [nowMs] may complete its firing. An accepted tap
     * opens a new window, so the tap after it is held to the same rule.
     */
    @Synchronized
    fun accept(nowMs: Long): Boolean {
        if (nowMs < blockedUntilMs) return false
        blockedUntilMs = nowMs + GUARD_MS
        return true
    }

    /** Forget any open window. For tests, which share this process-wide state. */
    @Synchronized
    fun reset() {
        blockedUntilMs = 0L
    }
}
