package ca.persistent.app.alarm

/**
 * Keeps follow-up nags that would land together a moment apart (GitHub issue #36).
 *
 * Reminders that fire at the same time with the same nag interval would otherwise
 * follow up in the same instant, every time. Each follow-up is several posts to the
 * shade (the foreground re-bind, the row, sometimes a stack move), and Android drops
 * an app's notification updates beyond about five a second ("Package enqueue rate
 * is ... Shedding"), so some rows lost their update or, after a stack move's cancel,
 * vanished until the next round. Placing each wake-up at least [gapMs] after any
 * other pending one spreads a burst of N follow-ups over N gaps, and because each
 * re-arm counts from its own (spaced) follow-up, they stay spread. A second keeps a
 * follow-up's few posts under the limit's moving average. The trade: N reminders on
 * an interval shorter than N seconds follow up about N seconds apart, which is late
 * but never lost, where a shed update could drop a row.
 *
 * Times are the caller's clock (elapsed realtime in the app). Pure and per process:
 * a fresh process re-arms every loop together, which this spreads again.
 */
class NagBurstSpacing(private val gapMs: Long) {
    private val pending = HashMap<String, Long>()

    /**
     * The trigger time for [occurrenceId]'s next follow-up, wanted at [wantedAt]: the
     * wanted time, or the first moment after it that is [gapMs] clear of every other
     * pending follow-up. Replaces this occurrence's previous placement.
     */
    fun place(occurrenceId: String, wantedAt: Long, now: Long): Long {
        pending.remove(occurrenceId)
        // Wake-ups already delivered no longer hold a place.
        pending.values.removeAll { it < now - gapMs }

        var at = wantedAt
        for (other in pending.values.sorted()) {
            if (other > at - gapMs && other < at + gapMs) at = other + gapMs
        }
        pending[occurrenceId] = at
        return at
    }

    /** The follow-up for [occurrenceId] was cancelled: it no longer holds a place. */
    fun forget(occurrenceId: String) {
        pending.remove(occurrenceId)
    }
}
