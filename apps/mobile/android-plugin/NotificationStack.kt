package ca.persistent.app.alarm

/**
 * Which shade stack a firing's notification joins, decided without Android so it can be
 * unit tested. [AlarmService.groupFor] supplies the live state; this owns the rule.
 *
 * - An alarm (inherent or escalated) is never stacked: it is the most urgent thing in the
 *   shade and must stay findable once its full-screen surface closes.
 * - A minimized soft nag joins the minimized stack, because one group cannot span the main
 *   and silent sections. During a call every firing moves to the call-deferred channel,
 *   which sits in the main section, so this does not apply then.
 * - A firing that has started nagging (its first timed follow-up went off unconfirmed) is
 *   left ungrouped. Nagging is an escalation, not a kind of reminder: a missed deadline
 *   steps the firing out of its usual stack, the way an alarm already stands apart.
 * - An unscheduled reminder (schedule kind `none`) waits until done rather than marking a
 *   time, so it joins the Unscheduled stack.
 * - Everything else, a scheduled firing, is left ungrouped, so a reminder that just came
 *   due is not hidden among standing ones. Android may still bundle an app's loose
 *   notifications into a system stack of its own; that stack is not ours.
 */
object NotificationStack {
    const val UNSCHEDULED = "ca.persistent.app.reminders.unscheduled"
    const val MINIMIZED = "ca.persistent.app.reminders.minimized"

    /**
     * @param alarm the firing rings as an alarm right now.
     * @param minimized its soft notification would post on the minimized channel.
     * @param callDeferred a call is holding it on the call-deferred channel.
     * @param nagging it has started nagging (see [AlarmService.isNagging]).
     * @param unscheduled its reminder has no schedule.
     * @return the group key, or null for an ungrouped notification.
     */
    fun groupFor(alarm: Boolean, minimized: Boolean, callDeferred: Boolean, nagging: Boolean, unscheduled: Boolean): String? {
        if (alarm) return null
        if (!callDeferred && minimized) return MINIMIZED
        if (nagging) return null
        return if (unscheduled) UNSCHEDULED else null
    }
}
