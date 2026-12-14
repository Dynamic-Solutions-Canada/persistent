package ca.persistent.app.alarm

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Exercises the waiting-alarm queue (calls, or no way to show an alarm) apart from Android UI and audio. */
class DeferredAlarmQueueTest {
    private fun alarm(id: String, canSilence: Boolean = false) = AlarmSpec(
        occurrenceId = id, fireAtMs = 0, title = id, body = "", alarm = true,
        soundIntervalSeconds = 0, ongoing = true, soundUri = "",
        canSilence = canSilence
    )

    @Test fun ignoredAlarmsWaitThroughCallThenResumeOnceInArrivalOrder() {
        val queue = DeferredAlarmQueue()
        queue.defer(alarm("first"))
        queue.defer(alarm("second"))
        assertTrue(queue.resume(mustWait = true).isEmpty())
        assertEquals(listOf("first", "second"), queue.resume(mustWait = false).map { it.occurrenceId })
        assertTrue(queue.resume(mustWait = false).isEmpty())
    }

    @Test fun handledAlarmNeverResumesButOtherAlarmsRemainPending() {
        val queue = DeferredAlarmQueue()
        queue.defer(alarm("handled"))
        queue.defer(alarm("ignored"))
        queue.remove("handled")
        assertEquals(listOf("ignored"), queue.resume(false).map { it.occurrenceId })
    }

    @Test fun duplicateOrEscalationRefreshesFullSpecWithoutDuplicatingOrReordering() {
        val queue = DeferredAlarmQueue()
        queue.defer(alarm("first"))
        queue.defer(alarm("second"))
        queue.defer(alarm("first", canSilence = true).copy(soundUri = "custom-tone"))
        val restored = DeferredAlarmQueue()
        queue.all().forEach { restored.defer(it) }
        val ready = restored.resume(false)
        assertEquals(listOf("first", "second"), ready.map { it.occurrenceId })
        assertTrue(ready.first().canSilence)
        assertEquals("custom-tone", ready.first().soundUri)
    }

    @Test fun clearingAllPreventsCallEndFromRevivingAlarms() {
        val queue = DeferredAlarmQueue()
        queue.defer(alarm("old-account"))
        queue.clear()
        assertTrue(queue.resume(false).isEmpty())
    }
}
