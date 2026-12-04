package ca.persistent.app.alarm

/**
 * How many soft nags the shade shows at once, and which ones, decided without Android so
 * it can be unit tested. [AlarmService] supplies the live state; this owns the rule.
 *
 * Android refuses an app's notifications past about 50 at a time ("Package has already
 * posted or enqueued 51 notifications"). A refused post looks to the service like a nag
 * that vanished, so it posted it again, and a backlog of a few hundred overdue reminders
 * turned that into a loop of notification work that froze the app. So the shade keeps a
 * budget below the limit:
 *
 * - Alarms (inherent or escalated) are never held back: they ring and must be findable.
 * - Soft nags fill what the alarms, the service's own summary and placeholder
 *   notifications, and a margin for share-request notifications leave, newest first:
 *   whatever came due most recently is the most likely to still matter.
 * - The rest are held back: not posted and not nagging, counted on one overflow summary
 *   instead. The app's Current list still shows every one of them.
 */
object ShadeBudget {
    /** Android's per-app limit on posted notifications. */
    const val ANDROID_LIMIT = 50

    /**
     * Posts the service keeps out of the soft budget: the foreground placeholder, the
     * Unscheduled, Minimized and overflow summaries, and room for share-request
     * notifications, which another part of the app posts.
     */
    const val RESERVED = 10

    /** The fewest soft nags shown even when many alarms are ringing. */
    const val MIN_SOFT = 10

    /** One soft nag competing for the budget. [dueAtMs] is when it came due. */
    data class Candidate(val occurrenceId: String, val dueAtMs: Long)

    /**
     * How many soft nags may be posted while [alarms] alarms are.
     * Never below [MIN_SOFT], so a burst of alarms cannot hide every nag.
     */
    fun softLimit(alarms: Int): Int = (ANDROID_LIMIT - RESERVED - alarms).coerceAtLeast(MIN_SOFT)

    /**
     * The soft nags to show from [candidates]: the newest [limit] by [Candidate.dueAtMs],
     * ties broken by id so every pass picks the same set. Returned newest first.
     */
    fun visible(candidates: Collection<Candidate>, limit: Int): List<String> =
        candidates
            .sortedWith(compareByDescending<Candidate> { it.dueAtMs }.thenBy { it.occurrenceId })
            .take(limit.coerceAtLeast(0))
            .map { it.occurrenceId }

    /**
     * The shown soft nag to hold back so a new one fits, or null when there is room.
     * [shown] are the soft nags posted now, not counting the newcomer: it is the oldest
     * of them once they already fill [limit].
     */
    fun evictFor(shown: Collection<Candidate>, limit: Int): String? {
        if (shown.size < limit) return null
        return shown
            .sortedWith(compareBy<Candidate> { it.dueAtMs }.thenByDescending { it.occurrenceId })
            .firstOrNull()
            ?.occurrenceId
    }
}
