package ca.persistent.app.alarm

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AlertVibrationTest {
    @Test fun remindersFollowTheSwitch() {
        assertTrue(AlertVibration.wanted(alarm = false, remindersEnabled = true))
        assertFalse(AlertVibration.wanted(alarm = false, remindersEnabled = false))
    }

    @Test fun alarmsVibrateWhateverTheSwitchSays() {
        assertTrue(AlertVibration.wanted(alarm = true, remindersEnabled = true))
        assertTrue(AlertVibration.wanted(alarm = true, remindersEnabled = false))
    }
}
