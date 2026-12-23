package ca.persistent.app.alarm

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.res.Configuration
import android.content.Context
import android.content.Intent
import android.app.Activity
import android.graphics.drawable.ColorDrawable
import androidx.core.view.WindowCompat
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONArray

/**
 * Native bridge for on-device exact alarms.
 *
 * Schedules `AlarmManager.setExactAndAllowWhileIdle` alarms that survive Doze.
 * When one fires, [AlarmReceiver] starts [AlarmService], which posts an ongoing,
 * full-screen, looping-sound notification that only "Done" can clear. Schedules
 * are mirrored in [AlarmStore] so [BootReceiver] can re-arm them after a reboot.
 *
 * Place this file under the generated Android project at
 * android/app/src/main/java/ca/persistent/app/alarm/ and register the plugin in
 * MainActivity (see README.md).
 */
@CapacitorPlugin(name = "AlarmPlugin")
class AlarmPlugin : Plugin() {

    /** Mirror display preferences only; never arm, acknowledge, or restart an alarm. */
    @PluginMethod
    fun setAppearance(call: PluginCall) {
        val appearance = call.getObject("appearance")
        if (appearance == null) {
            call.reject("Missing appearance")
            return
        }
        try {
            if (AlarmAppearance.save(context, appearance)) {
                context.sendBroadcast(Intent(AlarmAppearance.ACTION_CHANGED).setPackage(context.packageName))
                AlarmService.refreshAppearance(context)
            }
            activity.runOnUiThread { applyAppearance(activity) }
            call.resolve()
        } catch (error: Exception) {
            call.reject("Could not update appearance", error)
        }
    }

    /** Persist language without touching armed alarms, action queues, permissions or audio. */
    @PluginMethod
    fun setLocale(call: PluginCall) {
        val locale = call.getObject("locale")
        if (locale == null) {
            call.reject("Missing locale")
            return
        }
        activity.runOnUiThread {
            try {
                if (NativeText.save(context, locale)) refreshLanguage()
                call.resolve()
            } catch (error: Exception) {
                android.util.Log.w("PersistLocale", "Display preferences could not be saved", error)
                call.reject("Could not update language", error)
            }
        }
    }

    /** Read OS state before the hosted page publishes its possibly older localStorage choice. */
    @PluginMethod
    fun getLocale(call: PluginCall) {
        activity.runOnUiThread {
            try {
                NativeLanguage.initialize(context, call.getString("fallbackLanguageOverride"))
                call.resolve(JSObject(NativeLanguage.snapshot(context).toString()))
            } catch (error: Exception) {
                android.util.Log.w("PersistLocale", "Display preferences could not be read", error)
                call.reject("Could not read language", error)
            }
        }
    }

    private fun refreshLanguage() {
        context.sendBroadcast(Intent(AlarmAppearance.ACTION_CHANGED).setPackage(context.packageName))
        AlarmService.refreshAppearance(context)
        notifyListeners("localeChanged", JSObject(NativeLanguage.snapshot(context).toString()))
    }

    override fun load() {
        super.load()
        live = this
    }

    /**
     * Refresh system-dependent colors when returning from settings or another app, and
     * ring any alarm that waited because nothing could show it: with the app on screen,
     * its alarm screen can open.
     */
    override fun handleOnResume() {
        super.handleOnResume()
        applyAppearance(activity)
        refreshLanguage()
        AlarmService.releaseWaitingAlarms(context)
    }

    /** Match Android night-mode changes while the web shell remains foreground. */
    override fun handleOnConfigurationChanged(newConfig: Configuration) {
        super.handleOnConfigurationChanged(newConfig)
        applyAppearance(activity)
        refreshLanguage()
    }

    override fun handleOnDestroy() {
        if (live === this) live = null
        super.handleOnDestroy()
    }

    @PluginMethod
    fun scheduleAll(call: PluginCall) {
        val array: JSONArray = call.getArray("alarms") ?: JSONArray()
        val incoming = mutableListOf<AlarmSpec>()
        for (i in 0 until array.length()) {
            AlarmSpec.fromJson(array.optJSONObject(i))?.let { incoming.add(it) }
        }
        scheduleAll(context, incoming)
        call.resolve()
    }

    /**
     * Store the readable agenda: the wider set the car screen lists (see [AgendaStore]).
     * Separate from [scheduleAll] because nothing here is armed; it only redraws a list.
     */
    @PluginMethod
    fun setAgenda(call: PluginCall) {
        val array: JSONArray = call.getArray("entries") ?: JSONArray()
        val entries = mutableListOf<AgendaEntry>()
        for (i in 0 until array.length()) {
            AgendaEntry.fromJson(array.optJSONObject(i))?.let { entries.add(it) }
        }
        setAgenda(context, entries)
        call.resolve()
    }

    /** Mirror the config the background [SyncWorker] needs but can't read from the WebView. */
    @PluginMethod
    fun setSyncConfig(call: PluginCall) {
        val apiBaseUrl = call.getString("apiBaseUrl") ?: ""
        // Capture the session cookie HERE, in the WebView process, where CookieManager
        // is backed by a live cookie store. The background SyncWorker runs in a process
        // with NO WebView, where CookieManager.getCookie() returns null, so it cannot
        // read the cookie itself; we mirror it into AlarmStore for it. (It's HttpOnly,
        // so the JS side can't read it either: this native read is the only way.)
        val cm = android.webkit.CookieManager.getInstance()
        runCatching { cm.flush() }
        val fresh = if (apiBaseUrl.isNotEmpty()) cm.getCookie(apiBaseUrl) else null
        // An empty read keeps the stored cookie only for the same origin, and never after a
        // sign-out cleared it; see SessionMirror.
        val cookie = SessionMirror.cookieToKeep(
            fresh,
            stored = AlarmStore.authCookie(context),
            storedOrigin = AlarmStore.apiBaseUrl(context),
            origin = apiBaseUrl,
        )
        AlarmStore.setSyncConfig(
            context,
            apiBaseUrl = apiBaseUrl,
            alarmSoundUri = call.getString("alarmSoundUri") ?: "",
            notificationSoundUri = call.getString("notificationSoundUri") ?: "",
            nagSoundUri = call.getString("nagSoundUri") ?: "",
            authCookie = cookie,
            accountId = call.getString("accountId") ?: ""
        )
        call.resolve()
    }

    /** Enqueue the periodic background re-sync (idempotent). */
    @PluginMethod
    fun ensureBackgroundSync(call: PluginCall) {
        SyncWorker.ensureScheduled(context)
        call.resolve()
    }

    @PluginMethod
    fun cancel(call: PluginCall) {
        val occurrenceId = call.getString("occurrenceId") ?: run {
            call.reject("occurrenceId required")
            return
        }
        cancelAlarm(context, occurrenceId)
        AlarmStore.remove(context, occurrenceId)
        AlarmService.stopFor(context, occurrenceId)
        call.resolve()
    }

    /** Stop a ringing escalation alarm but keep its notification nagging (no ack). */
    @PluginMethod
    fun silence(call: PluginCall) {
        val occurrenceId = call.getString("occurrenceId") ?: run {
            call.reject("occurrenceId required")
            return
        }
        // Server-driven (already recorded server-side): downgrade locally without
        // re-queuing a pending silence.
        AlarmService.silenceLocal(context, occurrenceId)
        call.resolve()
    }

    @PluginMethod
    fun cancelAll(call: PluginCall) {
        for (existing in AlarmStore.all(context)) cancelAlarm(context, existing.occurrenceId)
        AlarmStore.replaceAll(context, emptyList())
        AlarmService.stopAll(context)
        // The page calls this only on sign-out or an account change, so the mirrored session
        // goes with the alarms: the worker must not keep presenting a revoked secret. The next
        // signed-in sync mirrors the new account's cookie.
        AlarmStore.clearSession(context)
        call.resolve()
    }

    /** Set the device-default shade prominence and re-post live notifications. */
    @PluginMethod
    fun setDefaultShadeProminence(call: PluginCall) {
        val minimized = call.getBoolean("minimized") ?: false
        AlarmService.setDefaultProminence(context, minimized)
        call.resolve()
    }

    /** Whether reminder notifications and nags vibrate on this device. */
    @PluginMethod
    fun getReminderVibration(call: PluginCall) {
        call.resolve(JSObject().put("enabled", AlarmStore.reminderVibration(context)))
    }

    /** Turn that vibration on or off, from the next notification or nag. */
    @PluginMethod
    fun setReminderVibration(call: PluginCall) {
        val enabled = call.getBoolean("enabled") ?: run {
            call.reject("enabled required")
            return
        }
        AlarmStore.setReminderVibration(context, enabled)
        call.resolve()
    }

    /**
     * Whether a fired alarm can actually be presented to the user, one flag per
     * grant in [AlarmPermissions.Grant]. `notifications` false (POST_NOTIFICATIONS
     * denied) is the worst case: the alarm would ring with no visible, stoppable
     * surface. The others degrade reliability without fully hiding the alarm.
     * `battery` was added later, so the WebView treats its absence (an older host)
     * as unknown rather than missing.
     */
    @PluginMethod
    fun alarmReadiness(call: PluginCall) {
        val result = JSObject()
        for ((key, satisfied) in AlarmPermissions.readiness(context)) result.put(key, satisfied)
        call.resolve(result)
    }

    /**
     * Open the system screen that changes one grant (`grant` is a readiness key).
     * Resolves immediately with whether a screen was opened; the WebView learns the
     * outcome by re-reading readiness when the app resumes. See [AlarmPermissions].
     */
    @PluginMethod
    fun openPermissionSettings(call: PluginCall) {
        val grant = AlarmPermissions.Grant.fromKey(call.getString("grant")) ?: run {
            call.reject("unknown grant")
            return
        }
        call.resolve(JSObject().put("opened", AlarmPermissions.openSettings(context, grant)))
    }

    /**
     * The shell's own third-party notices (HYG-3), generated into each variant's assets by
     * third-party-notices.gradle, for the web app's notices page to show beside its own.
     * Resolves `{ text }`, or rejects when the asset is missing (a build without it).
     */
    @PluginMethod
    fun readNotices(call: PluginCall) {
        val text = runCatching {
            context.assets.open("third_party_notices.txt").bufferedReader().use { it.readText() }
        }.getOrNull()
        if (text == null) {
            call.reject("notices unavailable")
            return
        }
        call.resolve(JSObject().put("text", text))
    }

    /**
     * Open one of the app's own pages in the system browser (A2), for what only a browser can
     * do, such as downloading the account export. Capacitor keeps same-origin links inside the
     * WebView, so the page cannot reach the browser with a link. Only the app's own origin is
     * accepted ([OwnOriginUrl]); no session or token is ever passed, the user signs in there.
     * Resolves when the browser was asked to open; rejects a refused URL or a missing browser.
     */
    @PluginMethod
    fun openInBrowser(call: PluginCall) {
        val url = OwnOriginUrl.allowed(call.getString("url"), bridge.appUrl) ?: run {
            call.reject("url is not on the app's origin")
            return
        }
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
            .addCategory(Intent.CATEGORY_BROWSABLE)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        runCatching { activity.startActivity(intent) }
            .onSuccess { call.resolve() }
            .onFailure { call.reject("no browser to open the page") }
    }

    /**
     * Move this install from the original address to the public one without signing out
     * (docs/host-bridge-contract.md). The page asks only when the server says so, online, with
     * no write queued. The host copies its own session cookie to the public origin, reads it
     * back, points the mirrored sync session there, and restarts the activity, whose launch
     * rule ([LaunchOrigin]) then picks the public origin and opens `#<carry>` once.
     * Rejects, changing nothing, when the page is not on the original address or no session
     * cookie can be copied.
     */
    @PluginMethod
    fun moveOrigin(call: PluginCall) {
        if (!OriginMove.isMovableFrom(bridge.appUrl)) {
            call.reject("not on the original address")
            return
        }
        val carry = OriginMove.validCarry(call.getString("carry"))
        val source = java.net.URI(bridge.appUrl).let { "${it.scheme}://${it.host}" }
        val target = LaunchOrigin.PUBLIC_ORIGIN

        activity.runOnUiThread {
            val cookies = android.webkit.CookieManager.getInstance()
            val secret = OriginMove.sessionSecret(cookies.getCookie(source))
            if (secret == null) {
                call.reject("no session to move")
                return@runOnUiThread
            }
            cookies.setCookie(target, OriginMove.cookieForTarget(secret)) { stored ->
                cookies.flush()
                val copied = OriginMove.sessionSecret(cookies.getCookie(target))
                if (!stored || copied != secret) {
                    android.util.Log.w("PersistLaunch", "session move refused: cookie copy did not stick")
                    call.reject("could not copy the session")
                    return@setCookie
                }
                if (!AlarmStore.moveOrigin(context, target, carry)) {
                    call.reject("could not save the new address")
                    return@setCookie
                }
                android.util.Log.i("PersistLaunch", "session moved to the public address; restarting")
                call.resolve(JSObject().put("moved", true))
                // Restart after the reply is delivered; onCreate then loads the public origin.
                activity.window.decorView.postDelayed({ activity.recreate() }, 250)
            }
        }
    }

    /** Older web bundles' entry point; new ones call [openPermissionSettings] after explaining. */
    @PluginMethod
    fun requestOverlayPermission(call: PluginCall) {
        AlarmPermissions.openSettings(context, AlarmPermissions.Grant.OVERLAY)
        call.resolve(JSObject().put("granted", AlarmPermissions.canShowAlarmSurfaceWhileUnlocked(context)))
    }

    @PluginMethod
    fun drainPendingAcks(call: PluginCall) {
        val ids = PendingAckStore.drain(context)
        val array = JSONArray()
        for (id in ids) array.put(id)
        call.resolve(JSObject().put("occurrenceIds", array))
    }

    /**
     * Return + clear what a tapped notification asked to open: a reminder id, or
     * (additively, for a share request) a page path. Older pages ignore `path`.
     */
    @PluginMethod
    fun consumePendingNavigation(call: PluginCall) {
        val reminderId = PendingNavStore.consume(context)
        val path = PendingNavStore.consumePath(context)
        call.resolve(
            JSObject()
                .put("reminderId", reminderId ?: "")
                .put("path", path ?: "")
        )
    }

    /** Drain native snoozes awaiting POST to the server. */
    @PluginMethod
    fun drainPendingSnoozes(call: PluginCall) {
        val array = JSONArray()
        for ((id, minutes) in PendingSnoozeStore.drain(context)) {
            array.put(JSObject().put("occurrenceId", id).put("minutes", minutes))
        }
        call.resolve(JSObject().put("snoozes", array))
    }

    /** Drain native silences awaiting POST to the server. */
    @PluginMethod
    fun drainPendingSilences(call: PluginCall) {
        val ids = PendingSilenceStore.drain(context)
        val array = JSONArray()
        for (id in ids) array.put(id)
        call.resolve(JSObject().put("occurrenceIds", array))
    }

    /** Open the system ringtone picker so the user can choose a sound. */
    @PluginMethod
    fun pickSound(call: PluginCall) {
        val ringtoneType =
            if (call.getString("type") == "notification") RingtoneManager.TYPE_NOTIFICATION else RingtoneManager.TYPE_ALARM
        val intent = Intent(RingtoneManager.ACTION_RINGTONE_PICKER).apply {
            putExtra(RingtoneManager.EXTRA_RINGTONE_TYPE, ringtoneType)
            putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_DEFAULT, true)
            putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_SILENT, false)
            putExtra(RingtoneManager.EXTRA_RINGTONE_TITLE, "Choose sound")
            call.getString("current")?.takeIf { it.isNotEmpty() }?.let {
                putExtra(RingtoneManager.EXTRA_RINGTONE_EXISTING_URI, Uri.parse(it))
            }
        }
        startActivityForResult(call, intent, "soundPicked")
    }

    @ActivityCallback
    private fun soundPicked(call: PluginCall, result: ActivityResult) {
        if (result.resultCode != Activity.RESULT_OK) {
            call.resolve(JSObject().put("cancelled", true))
            return
        }
        @Suppress("DEPRECATION")
        val uri: Uri? = result.data?.getParcelableExtra(RingtoneManager.EXTRA_RINGTONE_PICKED_URI)
        val title = uri?.let { RingtoneManager.getRingtone(context, it)?.getTitle(context) } ?: "Default"
        call.resolve(JSObject().put("uri", uri?.toString() ?: "").put("title", title))
    }

    /** Older web bundles' entry point; new ones call [openPermissionSettings] after explaining. */
    @PluginMethod
    fun ensureFullScreenIntent(call: PluginCall) {
        val grant = AlarmPermissions.Grant.FULL_SCREEN
        val allowed = AlarmPermissions.isSatisfied(context, grant)
        AlarmPermissions.openSettings(context, grant)
        call.resolve(JSObject().put("allowed", allowed))
    }

    /** Older web bundles' entry point; new ones call [openPermissionSettings] after explaining. */
    @PluginMethod
    fun requestBatteryExemption(call: PluginCall) {
        val grant = AlarmPermissions.Grant.BATTERY
        AlarmPermissions.openSettings(context, grant)
        call.resolve(JSObject().put("granted", AlarmPermissions.isSatisfied(context, grant)))
    }

    companion object {
        /** Apply persisted display colors to the web shell, without touching reminders. */
        @JvmStatic
        fun applyAppearance(activity: Activity) {
            val window = activity.window
            val controller = WindowCompat.getInsetsController(window, window.decorView)
            val light = !AlarmAppearance.isDark(activity)
            controller.isAppearanceLightStatusBars = light
            controller.isAppearanceLightNavigationBars = light
            window.setBackgroundDrawable(ColorDrawable(AlarmAppearance.palette(activity).background))
        }

        /**
         * The loaded plugin, or null before the WebView is up / after it is gone.
         * Only used to push [notifyPendingNavigation]; everything else is call-driven.
         */
        @Volatile
        private var live: AlarmPlugin? = null

        /**
         * Tell the WebView a notification tap left a reminder to open.
         *
         * Needed because the WebView otherwise only drains PendingNavStore on
         * Capacitor's `resume`, and `resume` does NOT fire when the activity was
         * already foreground: pulling down the shade over a running app never pauses
         * it, so a tap there stored the target and nothing ever picked it up. That is
         * the "tapped the notification and nothing happened" case. A cold start has no
         * plugin yet, which is fine: the startup drain in initNativeSync covers it.
         */
        @JvmStatic
        fun notifyPendingNavigation() {
            live?.notifyListeners("pendingNavigation", JSObject())
        }

        /**
         * Reconcile the on-device alarm set to [incoming] and re-arm. Shared by the
         * JS `scheduleAll` bridge call and the native [SyncWorker], so a foreground
         * sync and an autonomous background sync arm alarms identically.
         */
        fun scheduleAll(context: Context, incoming: List<AlarmSpec>) {
            // Replace the whole set: cancel everything we knew, then arm the new list.
            for (existing in AlarmStore.all(context)) cancelAlarm(context, existing.occurrenceId)
            AlarmStore.replaceAll(context, incoming)
            // Drop any live notification whose occurrence this sync no longer lists
            // (acked / superseded / deleted elsewhere while we were offline and (with
            // FCM off) couldn't get the dismiss). Otherwise a stale notification lingers,
            // and when a newer firing arrived meanwhile the user sees both: the old name
            // and the new. Sync's id is the base occurrence; escalation rides the base.
            val keepBaseIds = incoming.map { it.occurrenceId.removeSuffix(AlarmReceiver.ESC_SUFFIX) }.toSet()
            AlarmService.cancelMissing(context, keepBaseIds)
            val now = System.currentTimeMillis()
            for (alarm in incoming) {
                if (alarm.fireAtMs <= now) {
                    // Past-due: the fire already happened. A soft nag is (re)posted
                    // SILENTLY by ensureNags below, so a resync never re-sounds it;
                    // only an alarm/escalation still needs to ring: re-fire it unless
                    // it's already ringing.
                    if (!alarm.alarm) continue
                    val base = alarm.occurrenceId.removeSuffix(AlarmReceiver.ESC_SUFFIX)
                    val isEsc = base != alarm.occurrenceId
                    val alreadyRinging = if (isEsc) AlarmService.isAlarmActive(base) else AlarmService.isActive(base)
                    if (alreadyRinging) continue
                }
                armAlarm(context, alarm)
            }
            // Restore/maintain any overdue soft nag whose notification the OS dropped
            // (process/foreground-service killed): silently, so it's present until Done.
            AlarmService.ensureNags(context)
            // Apply edited text, tones, prominence and nag intervals to live reminders.
            AlarmService.refreshActiveReminders(context)
            // The armed set IS what the Android Auto screen lists (due now + the next 48
            // hours), so a resync is the one change to it that no notification reflects:
            // an added, retimed or deleted future reminder never touches the shade.
            CarListRefresh.notifyChanged(context)
        }

        /**
         * Replace the stored agenda and redraw the car list. Shared by the JS bridge and
         * the native [SyncWorker], exactly as [scheduleAll] is, so a foreground and a
         * background sync leave the device holding the same list.
         *
         * No alarm is touched: the agenda is what the car screen may *show*, and the
         * armed set it merges with is written only by [scheduleAll].
         */
        fun setAgenda(context: Context, entries: List<AgendaEntry>) {
            AgendaStore.replaceAll(context, entries)
            CarListRefresh.notifyChanged(context)
        }

        /** Build the PendingIntent that fires [AlarmReceiver] for an occurrence. */
        fun firePendingIntent(context: Context, occurrenceId: String): PendingIntent {
            val intent = Intent(context, AlarmReceiver::class.java).apply {
                action = AlarmReceiver.ACTION_FIRE
                putExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID, occurrenceId)
            }
            return PendingIntent.getBroadcast(
                context,
                occurrenceId.hashCode(),
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }

        fun armAlarm(context: Context, alarm: AlarmSpec) {
            val manager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            val pending = firePendingIntent(context, alarm.occurrenceId)
            // Exact + allow-while-idle so it fires precisely even in Doze.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !manager.canScheduleExactAlarms()) {
                // Fall back to a best-effort inexact alarm if exact isn't permitted.
                manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, alarm.fireAtMs, pending)
            } else {
                manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, alarm.fireAtMs, pending)
            }
        }

        fun cancelAlarm(context: Context, occurrenceId: String) {
            val manager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            manager.cancel(firePendingIntent(context, occurrenceId))
        }
    }
}
