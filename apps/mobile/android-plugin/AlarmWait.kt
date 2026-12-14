package ca.persistent.app.alarm

/**
 * Decides when a ringing alarm must wait silently instead of ringing.
 *
 * An alarm never rings with nothing on screen to identify and stop it. It waits during a
 * call, and while Android gives it no way to show itself: no notification (permission
 * denied) and no way to open the alarm screen (from Android 15, no "display over other
 * apps" while Persistent is not on screen). `AlarmService` reads the device state and
 * passes it in, so these rules stay testable on the JVM.
 */
object AlarmWait {
    /**
     * Whether a ringing alarm would have anything on screen: its notification, or the
     * alarm screen the service can open (from the background, or because the app is in
     * front, where Android lets it open its own screens freely).
     */
    fun canShow(notificationsVisible: Boolean, canLaunchFromBackground: Boolean, appOnScreen: Boolean): Boolean =
        notificationsVisible || canLaunchFromBackground || appOnScreen

    /**
     * Whether this start of an occurrence must wait silently instead of ringing.
     *
     * @param alarm the start is a ringing alarm; a soft nag never waits here.
     * @param callBusy a call (or anything else holding the audio mode) is under way.
     * @param canShow see [canShow].
     * @param restoringWaiting a silent re-assert of an alarm that was already waiting, which
     *   keeps waiting until the service resumes it deliberately.
     */
    fun mustWait(alarm: Boolean, callBusy: Boolean, canShow: Boolean, restoringWaiting: Boolean): Boolean =
        alarm && (callBusy || !canShow || restoringWaiting)

    /**
     * Whether ringing alarms go back to waiting when their screen has just left the
     * foreground. Whether the app is on screen is deliberately not an input: Android can
     * still report it in front for a moment after the screen left.
     */
    fun holdWhenScreenLeaves(notificationsVisible: Boolean, canLaunchFromBackground: Boolean): Boolean =
        !notificationsVisible && !canLaunchFromBackground
}
