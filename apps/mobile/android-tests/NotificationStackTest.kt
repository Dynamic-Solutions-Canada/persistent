package ca.persistent.app.alarm

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The shade-stack rule: scheduled firings, nagging firings and alarms apart, unscheduled
 * ones together, minimized ones in their own section.
 */
class NotificationStackTest {
    private fun group(
        alarm: Boolean = false,
        minimized: Boolean = false,
        call: Boolean = false,
        nagging: Boolean = false,
        unscheduled: Boolean = false
    ) = NotificationStack.groupFor(alarm, minimized, call, nagging, unscheduled)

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

    @Test fun aNaggingUnscheduledFiringLeavesTheUnscheduledStack() =
        assertNull(group(nagging = true, unscheduled = true))

    @Test fun aNaggingScheduledFiringStaysOnItsOwn() = assertNull(group(nagging = true))

    @Test fun aMinimizedNaggingFiringStaysInTheMinimizedSection() =
        // One group cannot span the main and silent sections, so minimized still wins.
        assertEquals(NotificationStack.MINIMIZED, group(minimized = true, nagging = true, unscheduled = true))

    @Test fun aNaggingFiringStaysApartDuringACall() =
        assertNull(group(minimized = true, call = true, nagging = true, unscheduled = true))
}
