package ca.persistent.app.alarm

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** A Done that completes on its first tap must not also complete whatever lands under the finger next. */
class SingleTapDoneGuardTest {
    private val start = 50_000L

    @Before fun forgetEarlierWindows() = SingleTapDoneGuard.reset()

    @Test fun aLoneTapIsAccepted() = assertTrue(SingleTapDoneGuard.accept(start))

    @Test fun aDoubleTapCompletesOnlyOnce() {
        assertTrue(SingleTapDoneGuard.accept(start))
        assertFalse(SingleTapDoneGuard.accept(start + 200))
    }

    @Test fun theNextDeliberateTapIsAccepted() {
        assertTrue(SingleTapDoneGuard.accept(start))
        assertTrue(SingleTapDoneGuard.accept(start + SingleTapDoneGuard.GUARD_MS))
    }

    @Test fun aTapAlreadyOnItsWayCannotCompleteAnArrivingPage() {
        SingleTapDoneGuard.surfaceChanged(start)
        assertFalse(SingleTapDoneGuard.accept(start + 300))
        assertTrue(SingleTapDoneGuard.accept(start + SingleTapDoneGuard.GUARD_MS))
    }

    @Test fun aRefusedTapDoesNotExtendTheWindow() {
        SingleTapDoneGuard.surfaceChanged(start)
        assertFalse(SingleTapDoneGuard.accept(start + 900))
        assertTrue(SingleTapDoneGuard.accept(start + SingleTapDoneGuard.GUARD_MS))
    }
}
