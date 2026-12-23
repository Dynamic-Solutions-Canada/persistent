package ca.persistent.app.alarm

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * Persists the scheduled-alarm set in SharedPreferences so [BootReceiver] can
 * re-arm exact alarms after a reboot (AlarmManager alarms don't survive reboot).
 */
object AlarmStore {
    private const val PREFS = "persistent_alarms"
    private const val KEY = "alarms"
    // Device-default shade prominence for reminders set to INHERIT (visual only).
    private const val KEY_DEFAULT_MINIMIZED = "default_minimized"
    // Whether reminder notifications and nags vibrate on this device (alarms always ask to).
    private const val KEY_REMINDER_VIBRATION = "reminder_vibration"
    // Config the background SyncWorker needs but can't read from the WebView.
    private const val KEY_API_BASE_URL = "api_base_url"
    private const val KEY_ALARM_SOUND = "alarm_sound_uri"
    private const val KEY_NOTIFICATION_SOUND = "notification_sound_uri"
    private const val KEY_NAG_SOUND = "nag_sound_uri"
    private const val KEY_AUTH_COOKIE = "auth_cookie"
    // The signed-in account's id, and whether a sign-out cleared it; see PushAccountGate.
    private const val KEY_ACCOUNT_ID = "account_id"
    private const val KEY_SIGNED_OUT = "signed_out"
    // The carry fragment the next launch opens with, after a move to the public address.
    private const val KEY_LAUNCH_FRAGMENT = "launch_fragment"
    // Occurrences this phone has already put in the shade. Lets a keep-alive restore
    // after process death come back quietly, while a reminder the phone never showed
    // still gets its banner on first appearance. Pruned to the stored set.
    private const val KEY_SHOWN = "shown_ids"
    // Occurrences that have started nagging: their first timed follow-up went off while
    // still unconfirmed. Nagging is an escalation, so it lasts until Done or a snooze
    // clears the firing, and has to survive process death or a restored notification
    // would drop back into its old stack. Pruned to the stored set, like KEY_SHOWN.
    private const val KEY_NAGGING = "nagging_ids"

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun defaultMinimized(context: Context): Boolean = prefs(context).getBoolean(KEY_DEFAULT_MINIMIZED, false)

    fun setDefaultMinimized(context: Context, value: Boolean) {
        prefs(context).edit().putBoolean(KEY_DEFAULT_MINIMIZED, value).apply()
    }

    /** The device's "Vibrate for reminders" switch; on until someone turns it off. */
    fun reminderVibration(context: Context): Boolean = prefs(context).getBoolean(KEY_REMINDER_VIBRATION, true)

    fun setReminderVibration(context: Context, enabled: Boolean) {
        prefs(context).edit().putBoolean(KEY_REMINDER_VIBRATION, enabled).apply()
    }

    /**
     * The WebView mirrors these on each foreground sync (see AlarmPlugin.setSyncConfig).
     *
     * @param accountId the signed-in account's id, stored when non-empty; "" (a page from
     *   before the field) keeps the stored one. Either it or a session cookie ends the
     *   signed-out state [clearSession] set ([PushAccountGate.signedInBy]).
     */
    fun setSyncConfig(
        context: Context,
        apiBaseUrl: String,
        alarmSoundUri: String,
        notificationSoundUri: String,
        nagSoundUri: String,
        authCookie: String,
        accountId: String
    ) {
        val editor = prefs(context).edit()
            .putString(KEY_API_BASE_URL, apiBaseUrl)
            .putString(KEY_ALARM_SOUND, alarmSoundUri)
            .putString(KEY_NOTIFICATION_SOUND, notificationSoundUri)
            .putString(KEY_NAG_SOUND, nagSoundUri)
            .putString(KEY_AUTH_COOKIE, authCookie)
        if (accountId.isNotEmpty()) editor.putString(KEY_ACCOUNT_ID, accountId)
        if (PushAccountGate.signedInBy(accountId, authCookie)) editor.putBoolean(KEY_SIGNED_OUT, false)
        editor.apply()
    }

    /**
     * Point the mirrored session at a new origin after its cookie was copied there, keeping the
     * cookie (it is the same secret) and remembering the carry fragment for the next launch.
     * Written synchronously, because the activity restarts and reads it straight away.
     *
     * @return whether the write reached storage.
     */
    fun moveOrigin(context: Context, origin: String, launchFragment: String?): Boolean =
        prefs(context).edit()
            .putString(KEY_API_BASE_URL, origin)
            .putString(KEY_LAUNCH_FRAGMENT, launchFragment ?: "")
            .commit()

    /** The carry fragment saved by [moveOrigin], removed as it is read, or null. */
    fun takeLaunchFragment(context: Context): String? {
        val fragment = prefs(context).getString(KEY_LAUNCH_FRAGMENT, "") ?: ""
        if (fragment.isEmpty()) return null
        prefs(context).edit().remove(KEY_LAUNCH_FRAGMENT).apply()
        return fragment
    }

    /**
     * Forget the mirrored session, its origin and its account, on sign-out or an account
     * change (gap #11). SyncClient sends nothing without a cookie, so a signed-out device
     * stops polling, and [PushAccountGate] ignores pushes that would show something until
     * the page mirrors a signed-in account again.
     */
    fun clearSession(context: Context) {
        prefs(context).edit()
            .remove(KEY_AUTH_COOKIE)
            .remove(KEY_API_BASE_URL)
            .remove(KEY_ACCOUNT_ID)
            .putBoolean(KEY_SIGNED_OUT, true)
            .apply()
    }

    /** The signed-in account the page last mirrored, or "" if none since the last sign-out. */
    fun accountId(context: Context): String = prefs(context).getString(KEY_ACCOUNT_ID, "") ?: ""

    /** True from a sign-out until the page mirrors a signed-in account again. */
    fun signedOut(context: Context): Boolean = prefs(context).getBoolean(KEY_SIGNED_OUT, false)

    /** API origin the app was last loaded from, or "" if the WebView never mirrored it. */
    fun apiBaseUrl(context: Context): String = prefs(context).getString(KEY_API_BASE_URL, "") ?: ""

    /**
     * The session Cookie header the WebView captured for the background worker: its
     * process has no WebView, so CookieManager is empty there and it can't read the
     * (HttpOnly) cookie itself. "" if never captured. See AlarmPlugin.setSyncConfig.
     */
    fun authCookie(context: Context): String = prefs(context).getString(KEY_AUTH_COOKIE, "") ?: ""

    /** Chosen tone URI for the given kind ("alarm"/"notification"/"nag"); "" = system default. */
    fun soundUri(context: Context, kind: String): String {
        val key = when (kind) {
            "alarm" -> KEY_ALARM_SOUND
            "nag" -> KEY_NAG_SOUND
            else -> KEY_NOTIFICATION_SOUND
        }
        return prefs(context).getString(key, "") ?: ""
    }

    fun all(context: Context): List<AlarmSpec> {
        val raw = prefs(context).getString(KEY, "[]") ?: "[]"
        val array = JSONArray(raw)
        val out = mutableListOf<AlarmSpec>()
        for (i in 0 until array.length()) {
            AlarmSpec.fromJson(array.optJSONObject(i))?.let { out.add(it) }
        }
        return out
    }

    fun replaceAll(context: Context, alarms: List<AlarmSpec>) {
        val array = JSONArray()
        for (alarm in alarms) array.put(alarm.toJson())
        // Keep "already shown" only for occurrences that still exist. An escalation's
        // `::esc` entry stands for its base occurrence, which owns the notification.
        val kept = alarms.map { it.occurrenceId.removeSuffix(AlarmReceiver.ESC_SUFFIX) }.toSet()
        // "Nagging" is kept only while the firing is still due. A firing snoozed on
        // another device comes back from a sync with a future fire time; its dismiss push
        // normally clears the mark, and this catches it when that push never arrived.
        val now = System.currentTimeMillis()
        val due = alarms.filter { it.fireAtMs <= now }.map { it.occurrenceId }.toSet()
        prefs(context).edit()
            .putString(KEY, array.toString())
            .putStringSet(KEY_SHOWN, idSet(context, KEY_SHOWN).filter { it in kept }.toSet())
            .putStringSet(KEY_NAGGING, idSet(context, KEY_NAGGING).filter { it in due }.toSet())
            .apply()
    }

    /** Record that this occurrence's notification has been shown on this phone. */
    fun markShown(context: Context, occurrenceId: String) = addIds(context, KEY_SHOWN, listOf(occurrenceId))

    /** [markShown] for many occurrences in one write (the shade budget holds back hundreds at once). */
    fun markShownAll(context: Context, occurrenceIds: Collection<String>) = addIds(context, KEY_SHOWN, occurrenceIds)

    /** Whether this phone has already shown this occurrence's notification. */
    fun wasShown(context: Context, occurrenceId: String): Boolean = hasId(context, KEY_SHOWN, occurrenceId)

    /** Forget that an occurrence was shown, so its next appearance alerts again. */
    fun forgetShown(context: Context, occurrenceId: String) = removeId(context, KEY_SHOWN, occurrenceId)

    /** Record that this occurrence has started nagging (see KEY_NAGGING). */
    fun markNagging(context: Context, occurrenceId: String) = addIds(context, KEY_NAGGING, listOf(occurrenceId))

    /** Whether this occurrence has started nagging on this phone. */
    fun hasStartedNagging(context: Context, occurrenceId: String): Boolean = hasId(context, KEY_NAGGING, occurrenceId)

    /** Forget that an occurrence was nagging, so a snooze re-fire starts out as a normal reminder. */
    fun forgetNagging(context: Context, occurrenceId: String) = removeId(context, KEY_NAGGING, occurrenceId)

    // --- Occurrence id sets ---------------------------------------------------
    // KEY_SHOWN and KEY_NAGGING are both plain sets of occurrence ids kept in step with
    // the stored alarms (see replaceAll); these do the reads and writes for either.

    /** A copy of one id set: SharedPreferences forbids mutating the set it returns. */
    private fun idSet(context: Context, key: String): Set<String> =
        prefs(context).getStringSet(key, emptySet())?.toSet() ?: emptySet()

    /** Membership without copying, since the stack rule asks this on every summary count. */
    private fun hasId(context: Context, key: String, occurrenceId: String): Boolean =
        prefs(context).getStringSet(key, emptySet())?.contains(occurrenceId) == true

    /** Add ids to a set, skipping the write when they are all there already. */
    private fun addIds(context: Context, key: String, occurrenceIds: Collection<String>) {
        val current = idSet(context, key)
        if (current.containsAll(occurrenceIds)) return
        prefs(context).edit().putStringSet(key, current + occurrenceIds).apply()
    }

    /** Remove one id from a set, skipping the write when it is absent. */
    private fun removeId(context: Context, key: String, occurrenceId: String) {
        val current = idSet(context, key)
        if (occurrenceId !in current) return
        prefs(context).edit().putStringSet(key, current - occurrenceId).apply()
    }

    fun put(context: Context, alarm: AlarmSpec) {
        val next = all(context).filter { it.occurrenceId != alarm.occurrenceId } + alarm
        replaceAll(context, next)
    }

    fun remove(context: Context, occurrenceId: String) {
        replaceAll(context, all(context).filter { it.occurrenceId != occurrenceId })
    }

    fun find(context: Context, occurrenceId: String): AlarmSpec? =
        all(context).firstOrNull { it.occurrenceId == occurrenceId }

    /**
     * Whether Done on this firing must be confirmed with a second tap
     * ([AlarmSpec.confirmDone]). Read from the store at the moment of the tap rather
     * than carried on the notification, so a setting changed since it was posted
     * applies without re-posting anything.
     *
     * The firing's own entry answers; its pending escalation entry stands in when
     * that is all the store holds. A firing the store has never seen (learned from a
     * push alone, or outliving a cleared session) confirms: the guard is the safe side.
     */
    fun confirmsDone(context: Context, occurrenceId: String): Boolean {
        val baseId = occurrenceId.removeSuffix(AlarmReceiver.ESC_SUFFIX)
        val spec = find(context, baseId) ?: find(context, baseId + AlarmReceiver.ESC_SUFFIX)
        return spec?.confirmDone ?: true
    }

    // --- Sound de-dup ---------------------------------------------------------
    // When did each occurrence last actually play its sound (epoch ms). Used to
    // debounce a near-simultaneous second alert for the SAME occurrence, e.g. the
    // on-device alarm plus a redundant server fire/escalate push (which falls back to
    // the default tone). Durable so it survives the process being killed between the
    // two triggers. Pruned to keep it small.
    private const val KEY_SOUNDED_AT = "sounded_at"

    /**
     * What an occurrence last sounded, or null when it has not. Each entry is `{at, alarm}`; a
     * bare timestamp from before the kind was recorded reads as a nag ([SoundStamp.legacy]).
     */
    fun lastSounded(context: Context, occurrenceId: String): SoundStamp? {
        val raw = prefs(context).getString(KEY_SOUNDED_AT, "{}") ?: "{}"
        return try {
            readStamp(JSONObject(raw), occurrenceId)
        } catch (_: Exception) {
            null
        }
    }

    /** Record that an occurrence just sounded, and whether that sound was the ringing alarm. */
    fun markSoundedNow(context: Context, occurrenceId: String, nowMs: Long, alarm: Boolean) {
        val raw = prefs(context).getString(KEY_SOUNDED_AT, "{}") ?: "{}"
        val obj = try {
            JSONObject(raw)
        } catch (_: Exception) {
            JSONObject()
        }
        obj.put(occurrenceId, JSONObject().put("at", nowMs).put("alarm", alarm))
        // Prune entries older than an hour so the map can't grow unbounded.
        val cutoff = nowMs - 3_600_000L
        val stale = mutableListOf<String>()
        val keys = obj.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            val stamp = readStamp(obj, k)
            if (stamp == null || stamp.atMs < cutoff) stale.add(k)
        }
        for (k in stale) obj.remove(k)
        prefs(context).edit().putString(KEY_SOUNDED_AT, obj.toString()).apply()
    }

    /** One `sounded_at` entry, in either the `{at, alarm}` form or the legacy bare timestamp. */
    private fun readStamp(obj: JSONObject, occurrenceId: String): SoundStamp? {
        val entry = obj.opt(occurrenceId) ?: return null
        return when (entry) {
            is JSONObject -> SoundStamp(entry.optLong("at", 0L), entry.optBoolean("alarm", false))
            is Number -> SoundStamp.legacy(entry.toLong())
            else -> null
        }
    }

    /** Forget an occurrence's last-sounded time so its next fire (or snooze re-fire) sounds. */
    fun clearSounded(context: Context, occurrenceId: String) {
        val raw = prefs(context).getString(KEY_SOUNDED_AT, "{}") ?: return
        val obj = try {
            JSONObject(raw)
        } catch (_: Exception) {
            return
        }
        if (obj.has(occurrenceId)) {
            obj.remove(occurrenceId)
            prefs(context).edit().putString(KEY_SOUNDED_AT, obj.toString()).apply()
        }
    }
}
