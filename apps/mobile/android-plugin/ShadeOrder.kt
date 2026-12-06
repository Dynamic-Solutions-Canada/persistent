package ca.persistent.app.alarm

/**
 * The order of reminders inside a shade stack, the same rule the app's lists follow
 * (`apps/web/src/lib/firingOrder.ts`):
 *
 * - The newest appearance comes first. A follow-up nag re-stamps a firing's post
 *   time, so it rises back to the top.
 * - A reminder with no date has no moment of its own beyond when it was made or last
 *   changed, so its last edit counts as it appearing again: adding an item to an
 *   unscheduled to-do brings it to the top of its stack.
 * - Among firings that appeared in the same minute, the last-edited reminder leads,
 *   then the exact moment. Whole minutes keep the order consistent while letting an
 *   edit decide between firings posted moments apart.
 *
 * Android reads the sort key only inside a group (a stack), so rows shown on their own
 * keep Android's order. Pure, so the rule is unit-tested without a device.
 */
object ShadeOrder {
    private const val MINUTE_MS = 60_000L

    /** When a firing counts as having appeared, for ordering. */
    fun orderAt(postedMs: Long, editedAtMs: Long, unscheduled: Boolean): Long =
        if (unscheduled) maxOf(postedMs, editedAtMs) else postedMs

    /**
     * The notification sort key. Android sorts keys as strings, smallest first, so each
     * part is inverted and zero-padded to make the largest value sort first.
     */
    fun sortKey(postedMs: Long, editedAtMs: Long, unscheduled: Boolean): String {
        val at = orderAt(postedMs, editedAtMs, unscheduled)
        return inverted(at / MINUTE_MS) + inverted(editedAtMs) + inverted(at)
    }

    private fun inverted(value: Long): String =
        (Long.MAX_VALUE - value.coerceAtLeast(0L)).toString().padStart(19, '0')
}
