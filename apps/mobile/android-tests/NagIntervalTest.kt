package ca.persistent.app.alarm

import org.junit.Assert.assertEquals
import org.junit.Test

/** How a nag interval breaks down for its notification label. */
class NagIntervalTest {
    @Test fun minutesStayMinutes() =
        assertEquals(NagInterval.Parts(0, 0, 5), NagInterval.split(300))

    @Test fun partMinutesRoundUp() =
        assertEquals(NagInterval.Parts(0, 0, 1), NagInterval.split(30))

    @Test fun hoursAndMinutesSplit() =
        assertEquals(NagInterval.Parts(0, 1, 30), NagInterval.split(90 * 60))

    @Test fun aWholeDayIsOneDay() =
        assertEquals(NagInterval.Parts(1, 0, 0), NagInterval.split(24 * 60 * 60))

    @Test fun longIntervalsKeepEveryPart() =
        assertEquals(NagInterval.Parts(2, 3, 4), NagInterval.split(((2 * 24 + 3) * 60 + 4) * 60))

    @Test(expected = IllegalArgumentException::class)
    fun zeroIsNotAnInterval() {
        NagInterval.split(0)
    }
}
