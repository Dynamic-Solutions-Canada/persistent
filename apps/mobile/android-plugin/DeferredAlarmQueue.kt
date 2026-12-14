package ca.persistent.app.alarm

/**
 * Keeps alarms that are waiting to ring independent, in arrival order, until handled or
 * resumed. An alarm waits during a call, or while Android gives it no way to show itself
 * (see `AlarmService.alarmCanShow`). The caller decides which; the queue only keeps order.
 */
class DeferredAlarmQueue {
    private val pending = LinkedHashMap<String, AlarmSpec>()

    /** An escalation or duplicate updates the same obligation without changing its order. */
    fun defer(spec: AlarmSpec) {
        pending[spec.occurrenceId] = spec
    }

    operator fun contains(occurrenceId: String): Boolean = pending.containsKey(occurrenceId)

    /** Done, Snooze, De-escalate and remote cancellation all remove the waiting obligation. */
    fun remove(occurrenceId: String) {
        pending.remove(occurrenceId)
    }

    fun clear() {
        pending.clear()
    }

    /** Snapshot for durable recovery, preserving the live escalation spec. */
    fun all(): List<AlarmSpec> = pending.values.toList()

    /**
     * Returns pending alarms once, when nothing holds them any more.
     *
     * @param mustWait Whether a reason to wait still applies (a call under way, or no way to
     *   show the alarm); while it does, nothing drains.
     */
    fun resume(mustWait: Boolean): List<AlarmSpec> {
        if (mustWait) return emptyList()
        val ready = all()
        clear()
        return ready
    }
}
