package ca.persistent.app.alarm

import android.media.AudioAttributes
import android.os.Build
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator

/**
 * The buzz that goes with a reminder notification, a nag or a ringing alarm.
 *
 * The service vibrates by itself (its notification channels are silent), so it has to
 * say what each buzz is for. Untagged, Android files it under media: a phone with
 * notification vibration turned off, or on silent, still buzzed for every reminder.
 * Tagged, each kind follows its own Android setting. Silent mode stops notification
 * vibration but not alarm vibration.
 */
object AlertVibration {
    /** Two buzzes: wait, on, off, on, in milliseconds. */
    private val PATTERN = longArrayOf(0, 600, 400, 600)
    private const val NO_REPEAT = -1

    /**
     * Whether to ask for a buzz at all. The device's "Vibrate for reminders" switch covers
     * notifications and nags only: an alarm must stay noticeable, and Android has its own
     * setting for alarm vibration.
     */
    fun wanted(alarm: Boolean, remindersEnabled: Boolean): Boolean = alarm || remindersEnabled

    /** Play the pattern once, as an alarm or as a notification. */
    fun play(vibrator: Vibrator, alarm: Boolean) {
        when {
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU -> {
                val usage = if (alarm) VibrationAttributes.USAGE_ALARM else VibrationAttributes.USAGE_NOTIFICATION
                vibrator.vibrate(
                    VibrationEffect.createWaveform(PATTERN, NO_REPEAT),
                    VibrationAttributes.createForUsage(usage)
                )
            }
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ->
                @Suppress("DEPRECATION")
                vibrator.vibrate(VibrationEffect.createWaveform(PATTERN, NO_REPEAT), audioAttributes(alarm))
            else ->
                @Suppress("DEPRECATION")
                vibrator.vibrate(PATTERN, NO_REPEAT, audioAttributes(alarm))
        }
    }

    /** Before Android 13 a vibration states its purpose with audio attributes. */
    private fun audioAttributes(alarm: Boolean): AudioAttributes =
        AudioAttributes.Builder()
            .setUsage(if (alarm) AudioAttributes.USAGE_ALARM else AudioAttributes.USAGE_NOTIFICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()
}
