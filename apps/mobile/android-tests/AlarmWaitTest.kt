package ca.persistent.app.alarm

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Exercises when an alarm waits silently instead of ringing with nothing on screen. */
class AlarmWaitTest {
    @Test fun anyOneWayToShowTheAlarmIsEnough() {
        assertTrue(AlarmWait.canShow(notificationsVisible = true, canLaunchFromBackground = false, appOnScreen = false))
        assertTrue(AlarmWait.canShow(notificationsVisible = false, canLaunchFromBackground = true, appOnScreen = false))
        assertTrue(AlarmWait.canShow(notificationsVisible = false, canLaunchFromBackground = false, appOnScreen = true))
        assertFalse(AlarmWait.canShow(notificationsVisible = false, canLaunchFromBackground = false, appOnScreen = false))
    }

    @Test fun anAlarmThatCanShowRingsWhenNoCallIsUnderWay() =
        assertFalse(AlarmWait.mustWait(alarm = true, callBusy = false, canShow = true, restoringWaiting = false))

    @Test fun anAlarmWaitsDuringACall() =
        assertTrue(AlarmWait.mustWait(alarm = true, callBusy = true, canShow = true, restoringWaiting = false))

    @Test fun anAlarmWithNothingToShowItWaits() =
        assertTrue(AlarmWait.mustWait(alarm = true, callBusy = false, canShow = false, restoringWaiting = false))

    @Test fun aRestoredWaitingAlarmKeepsWaiting() =
        assertTrue(AlarmWait.mustWait(alarm = true, callBusy = false, canShow = true, restoringWaiting = true))

    @Test fun aSoftNagNeverWaits() =
        assertFalse(AlarmWait.mustWait(alarm = false, callBusy = true, canShow = false, restoringWaiting = true))

    @Test fun leavingTheScreenHoldsOnlyWhenNothingElseCanShowTheAlarm() {
        assertTrue(AlarmWait.holdWhenScreenLeaves(notificationsVisible = false, canLaunchFromBackground = false))
        assertFalse(AlarmWait.holdWhenScreenLeaves(notificationsVisible = true, canLaunchFromBackground = false))
        assertFalse(AlarmWait.holdWhenScreenLeaves(notificationsVisible = false, canLaunchFromBackground = true))
    }
}
