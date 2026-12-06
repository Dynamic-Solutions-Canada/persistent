package ca.persistent.app.alarm

import org.junit.Assert.assertEquals
import org.junit.Test

/** Follow-ups that would land together are spread a gap apart (issue #36). */
class NagBurstSpacingTest {
    private val gap = 1_000L

    @Test fun aLoneFollowUpKeepsItsTime() =
        assertEquals(60_000L, NagBurstSpacing(gap).place("a", 60_000L, now = 0L))

    @Test fun simultaneousFollowUpsAreSpreadByTheGap() {
        val spacing = NagBurstSpacing(gap)
        val placed = (1..4).map { spacing.place("n$it", 60_000L, now = 0L) }
        assertEquals(listOf(60_000L, 61_000L, 62_000L, 63_000L), placed)
    }

    @Test fun aNearMissIsPushedClearOfTheOther() {
        val spacing = NagBurstSpacing(gap)
        spacing.place("a", 60_000L, now = 0L)
        assertEquals(61_000L, spacing.place("b", 60_400L, now = 0L))
    }

    @Test fun reArmingReplacesTheOccurrencesOwnPlace() {
        val spacing = NagBurstSpacing(gap)
        spacing.place("a", 60_000L, now = 0L)
        assertEquals(60_000L, spacing.place("a", 60_000L, now = 0L))
    }

    @Test fun aCancelledFollowUpFreesItsPlace() {
        val spacing = NagBurstSpacing(gap)
        spacing.place("a", 60_000L, now = 0L)
        spacing.forget("a")
        assertEquals(60_000L, spacing.place("b", 60_000L, now = 0L))
    }

    @Test fun deliveredFollowUpsNoLongerHoldAPlace() {
        val spacing = NagBurstSpacing(gap)
        spacing.place("a", 60_000L, now = 0L)
        // "a" went off at 60 s; at 120 s a follow-up wanted right beside it is free.
        assertEquals(60_500L, spacing.place("b", 60_500L, now = 120_000L))
    }
}
