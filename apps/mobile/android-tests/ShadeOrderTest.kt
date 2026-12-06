package ca.persistent.app.alarm

import org.junit.Assert.assertEquals
import org.junit.Test

/** The order inside a shade stack: newest first, with an edit deciding ties. */
class ShadeOrderTest {
    private data class Row(val id: String, val posted: Long, val edited: Long, val unscheduled: Boolean = false)

    private fun order(vararg rows: Row): List<String> =
        rows.sortedBy { ShadeOrder.sortKey(it.posted, it.edited, it.unscheduled) }.map { it.id }

    private val minute = 60_000L
    private val base = 1_785_000_000_000L - (1_785_000_000_000L % minute)

    @Test fun newestPostComesFirst() = assertEquals(
        listOf("newer", "older"),
        order(Row("older", base, base + 10 * minute), Row("newer", base + 5 * minute, 0))
    )

    @Test fun editingAnUnscheduledReminderBringsItToTheTop() = assertEquals(
        listOf("edited", "newer"),
        order(
            Row("newer", base + 5 * minute, base + 5 * minute, unscheduled = true),
            Row("edited", base, base + 10 * minute, unscheduled = true)
        )
    )

    @Test fun sameMinutePutsTheLastEditedFirst() = assertEquals(
        listOf("edited-later", "posted-later"),
        order(
            Row("posted-later", base + 480, base - 20 * minute),
            Row("edited-later", base + 120, base - 2 * minute)
        )
    )

    @Test fun unknownEditTimeKeepsPostOrder() = assertEquals(
        listOf("newer", "older"),
        order(Row("older", base, 0), Row("newer", base + 900, 0))
    )
}
