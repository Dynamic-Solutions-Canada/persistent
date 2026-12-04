package ca.persistent.app.alarm

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The shade budget: the newest soft nags fit under Android's limit, the rest wait. */
class ShadeBudgetTest {
    private fun nag(id: String, dueAt: Long) = ShadeBudget.Candidate(id, dueAt)

    @Test fun theSoftBudgetLeavesRoomForAlarmsAndTheServicesOwnPosts() {
        assertEquals(40, ShadeBudget.softLimit(alarms = 0))
        assertEquals(35, ShadeBudget.softLimit(alarms = 5))
        // A worst case stays under Android's limit: soft + alarms + reserved.
        assertEquals(ShadeBudget.ANDROID_LIMIT, ShadeBudget.softLimit(3) + 3 + ShadeBudget.RESERVED)
    }

    @Test fun manyAlarmsStillLeaveSomeNagsShown() =
        assertEquals(ShadeBudget.MIN_SOFT, ShadeBudget.softLimit(alarms = 60))

    @Test fun theNewestNagsAreShownNewestFirst() {
        val backlog = (1..196).map { nag("occ$it", dueAt = it.toLong()) }
        val shown = ShadeBudget.visible(backlog, limit = 40)
        assertEquals(40, shown.size)
        assertEquals("occ196", shown.first())
        assertEquals("occ157", shown.last())
    }

    @Test fun equalDueTimesPickTheSameSetEveryPass() {
        val a = listOf(nag("b", 5), nag("a", 5), nag("c", 5))
        assertEquals(listOf("a", "b"), ShadeBudget.visible(a, 2))
        assertEquals(listOf("a", "b"), ShadeBudget.visible(a.reversed(), 2))
    }

    @Test fun aBacklogSmallerThanTheBudgetIsAllShown() =
        assertEquals(2, ShadeBudget.visible(listOf(nag("a", 1), nag("b", 2)), 40).size)

    @Test fun thereIsRoomUntilTheBudgetIsFull() =
        assertNull(ShadeBudget.evictFor(listOf(nag("a", 1), nag("b", 2)), limit = 3))

    @Test fun aFullShadeGivesUpItsOldestNag() =
        assertEquals("a", ShadeBudget.evictFor(listOf(nag("b", 2), nag("a", 1), nag("c", 3)), limit = 3))

    @Test fun evictionAgreesWithVisibleOnTies() {
        // The nag `visible` would leave out of a full shade is the one evicted.
        val shown = listOf(nag("a", 5), nag("b", 5), nag("c", 5))
        val kept = ShadeBudget.visible(shown, 2)
        assertEquals(shown.map { it.occurrenceId }.first { it !in kept }, ShadeBudget.evictFor(shown, 3))
    }
}
