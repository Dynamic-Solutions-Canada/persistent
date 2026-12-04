package ca.persistent.app.alarm

import android.content.Context

/**
 * The reminder id the user tapped on a notification, awaiting the WebView to pick
 * it up and navigate (it owns the router). Mirrors PendingAckStore but holds a
 * single most-recent value.
 */
object PendingNavStore {
    private const val PREFS = "persistent_alarms"
    private const val KEY = "pending_nav_reminder"
    private const val KEY_PATH = "pending_nav_path"

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun set(context: Context, reminderId: String) {
        prefs(context).edit().putString(KEY, reminderId).apply()
    }

    /**
     * Park an app page to open instead of a reminder, for a notification that is
     * not about one reminder (a share request opens "/"). The page only accepts the
     * paths it allows, so this never becomes a general deep link.
     */
    fun setPath(context: Context, path: String) {
        prefs(context).edit().putString(KEY_PATH, path).apply()
    }

    /** Return and clear the pending page path, or null if none. */
    fun consumePath(context: Context): String? {
        val path = prefs(context).getString(KEY_PATH, null)
        if (path != null) prefs(context).edit().remove(KEY_PATH).apply()
        return path?.ifEmpty { null }
    }

    /** Return and clear the pending reminder id, or null if none. */
    fun consume(context: Context): String? {
        val id = prefs(context).getString(KEY, null)
        if (id != null) prefs(context).edit().remove(KEY).apply()
        return id?.ifEmpty { null }
    }
}
