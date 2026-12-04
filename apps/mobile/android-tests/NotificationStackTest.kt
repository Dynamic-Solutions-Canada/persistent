package ca.persistent.app.alarm

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The shade-stack rule: scheduled firings and alarms apart, unscheduled ones together. */
class NotificationStackTest {
    private fun group(alarm: Boolean = false, minimized: Boolean = false, call: Boolean = false, unscheduled: Boolean = false) =
        NotificationStack.groupFor(alarm, minimized, call, unscheduled)

    @Test fun scheduledFiringShowsOnItsOwn() = assertNull(group())

    @Test fun unscheduledFiringsStackTogether() =
        assertEquals(NotificationStack.UNSCHEDULED, group(unscheduled = true))

    @Test fun alarmsAreNeverStackedEvenWhenUnscheduledOrMinimized() =
        assertNull(group(alarm = true, minimized = true, unscheduled = true))

    @Test fun minimizedNagsKeepTheirOwnStack() {
        assertEquals(NotificationStack.MINIMIZED, group(minimized = true))
        assertEquals(NotificationStack.MINIMIZED, group(minimized = true, unscheduled = true))
    }

    @Test fun aCallMovesMinimizedNagsBackToTheMainSection() {
        assertNull(group(minimized = true, call = true))
        assertEquals(NotificationStack.UNSCHEDULED, group(minimized = true, call = true, unscheduled = true))
    }
}
