package ca.persistent.app.alarm

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import ca.persistent.app.MainActivity
import ca.persistent.app.R

/**
 * Shows a `request` push: someone offered this account a shared reminder or an
 * assignment (GitHub issue #35). Unlike every other push this is not a reminder
 * firing: it is an ordinary, dismissible notification with the system's default
 * sound, on its own channel so people can silence requests without touching their
 * alarms. The server builds the title in this device's language and the body is
 * the reminder's own title, so nothing here is translated.
 *
 * Tapping it opens the app on Current, where the request waits with Accept and
 * Decline. Nothing is accepted from the notification itself: answering needs the
 * signed-in web app, and a stray tap should never grant access.
 */
object RequestNotifier {
    const val CHANNEL_REQUESTS = "persistent_requests"
    /** The page path a tap asks the WebView to open (drained via PendingNavStore). */
    const val EXTRA_OPEN_PATH = "ca.persistent.app.OPEN_PATH"

    fun show(context: Context, data: Map<String, String>) {
        val title = data["title"].orEmpty()
        val body = data["body"].orEmpty()
        if (title.isEmpty()) return
        ensureChannel(context)

        // One notification per offered reminder: a second push about the same
        // request replaces the first instead of stacking.
        val id = ("request:" + data["requestKind"] + ":" + title + ":" + body).hashCode()
        val open = PendingIntent.getActivity(
            context,
            id,
            Intent(context, MainActivity::class.java)
                .setAction(Intent.ACTION_MAIN)
                .putExtra(EXTRA_OPEN_PATH, "/")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notification = NotificationCompat.Builder(context, CHANNEL_REQUESTS)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setCategory(NotificationCompat.CATEGORY_SOCIAL)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()

        // Without the notification permission (Android 13+) there is nothing to
        // show; the request still waits in the app.
        val manager = NotificationManagerCompat.from(context)
        if (!manager.areNotificationsEnabled()) return
        try {
            manager.notify(id, notification)
        } catch (error: SecurityException) {
            android.util.Log.w("PersistAlarm", "request notification refused", error)
        }
    }

    private fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        if (manager.getNotificationChannel(CHANNEL_REQUESTS) != null) return
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_REQUESTS, "Share requests", NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = "Someone wants to share or assign a reminder to you"
            }
        )
    }
}
