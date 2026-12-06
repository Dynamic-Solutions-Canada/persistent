package ca.persistent.app.alarm

/**
 * Splits a nag interval into the whole days, hours and minutes its label shows, free of
 * Android so it can be unit tested. [NativeText.nagging] turns the parts into
 * localized words.
 *
 * The editor picks intervals in whole minutes, so seconds round up to the next minute: a
 * stray 30 seconds reads as "1 min", never as nothing. Zero parts are dropped, so 90
 * minutes is one hour and 30 minutes, and a whole day is just one day.
 */
object NagInterval {
    /** An interval as the whole days, hours and minutes its label shows. */
    data class Parts(val days: Int, val hours: Int, val minutes: Int)

    /**
     * @param seconds the reminder's nag interval; must be positive.
     * @return the interval as days, hours and minutes, each below its next unit.
     */
    fun split(seconds: Int): Parts {
        require(seconds > 0) { "A nag interval must be positive: $seconds" }
        val totalMinutes = (seconds + 59) / 60
        return Parts(
            days = totalMinutes / MINUTES_PER_DAY,
            hours = (totalMinutes % MINUTES_PER_DAY) / 60,
            minutes = totalMinutes % 60,
        )
    }

    private const val MINUTES_PER_DAY = 24 * 60
}
