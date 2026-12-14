package ca.persistent.app.alarm

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import ca.persistent.app.MainActivity
import ca.persistent.app.R

/**
 * Foreground service that runs the actual alarms: ongoing, non-dismissable,
 * full-screen notifications plus looping sound/vibration that stop ONLY when the
 * user taps "Done". Multiple occurrences can be active at once: each gets its
 * own notification (distinct id) so they all show simultaneously; the service
 * stays alive until the last one is cleared.
 *
 * "Done" is authoritative locally (stops the alarm immediately) and enqueues a
 * pending ack that the WebView delivers to the server (it holds the cookie).
 */
class AlarmService : Service() {

    private var callAudioBusy = false
    // Soft nags that genuinely alerted (first fire or follow-up) during a call, which
    // posted them silently on their own channel instead (see [buildNotification]).
    // When the call ends these, and only these, are re-posted with a banner; every
    // other soft nag is left untouched across the call. See [reconcileCallAudio].
    private val heldByCall = HashSet<String>()
    // Soft nags last posted silently because they came back after being gone (a
    // channel move, or the keep-alive after process death). Every later incidental
    // re-post of the same notification stays silent too, until a genuine alert (a
    // follow-up nag, a new fire, a banner a call held back) removes it. Measured on a
    // Pixel 5 (Android 17): the keep-alive's silent post followed milliseconds later
    // by the foreground re-bind's ordinary post reached SystemUI as one new,
    // non-silent notification and popped a banner. See [buildNotification].
    private val quietPosted = HashSet<String>()
    private var callAudioMonitor: CallAudioMonitor? = null
    private val deferredAlarms = DeferredAlarmQueue()

    private val active = LinkedHashMap<String, AlarmSpec>()
    // Occurrences whose notification is showing the "tap again to confirm" prompt.
    private val confirming = HashSet<String>()
    // First-post time per occurrence, pinned so re-posts don't reorder the shade.
    private val postedAt = HashMap<String, Long>()
    // When each occurrence last GENUINELY alerted: its first fire, or a follow-up nag.
    // Deliberately NOT stamped by the incidental re-posts (keep-alive, swipe-reshow,
    // style/text refresh), which is what separates "this reminder is happening"
    // from "this reminder is still on screen". Only the car mirror reads it; see
    // [mirrorsToCar]. In-memory on purpose: a fresh process has genuinely alerted for
    // nothing yet, so an empty map is the correct answer after a cold start.
    private val alertedAt = HashMap<String, Long>()
    // Occurrences the user has ASKED to see in the car, by opening the app on the head
    // unit (see ACTION_MIRROR_CAR_ALL). Held apart from [alertedAt] because it answers a
    // different question: not "did this reminder happen since we connected" but "did the
    // driver ask for the list".
    private val carRequested = HashSet<String>()
    // Which projection session those requests belong to (`CarProjection.projectingSince`,
    // which is 0 off the car and a fresh instant on each connect). Stamped rather than
    // cleared on a disconnect hook, so the request expires on its own: a *new* connection
    // starts quiet, which is the whole point of not replaying the backlog.
    private var carRequestedSince = 0L
    private val loops = HashMap<String, Runnable>()
    private var player: MediaPlayer? = null
    private var continuousAlarm = false
    // Which tone the looping alarm is currently playing (uri to title), so a second
    // alarm ringing the same tone doesn't restart it. See ringTone.
    private var soundingTone: Pair<String, String>? = null
    private var vibrator: Vibrator? = null
    private val handler = Handler(Looper.getMainLooper())
    // What each group summary last showed (see [updateSummary]): its count, wording and
    // look, or [SUMMARY_CANCELLED]. Skips re-posting an unchanged summary, which every
    // follow-up used to do twice, feeding Android's per-app update limit (issue #36).
    private val summaryShown = HashMap<Int, String>()
    // One check shortly after a summary changes, re-posting it if Android shed the update.
    private val summaryCheck = Runnable { checkSummaries() }
    // One keep-alive pass shortly after rows were cancelled and re-posted, putting back
    // any whose re-post Android shed (issue #36); see [scheduleShadeCheck].
    private var checkingShade = false
    private val shadeCheck = Runnable {
        checkingShade = true
        try {
            ensureNags()
        } finally {
            checkingShade = false
        }
    }
    // Follow-up nags wake the device through AlarmManager, not this Handler: a
    // Handler counts uptime, which stops in deep sleep (see NagWakeups).
    private var lastNagGeneration = 0L
    private val nagLoops = NotificationNagLoop(
        schedule = { occurrenceId, generation, delayMs -> NagWakeups.schedule(this, occurrenceId, generation, delayMs) },
        cancel = { occurrenceId -> NagWakeups.cancel(this, occurrenceId) },
        notify = { occurrenceId -> reNotify(occurrenceId) },
        // Boot-relative nanoseconds never repeat within a boot, and AlarmManager drops
        // pending alarms on reboot, so no wake-up from an earlier process can match.
        newGeneration = {
            maxOf(lastNagGeneration + 1, android.os.SystemClock.elapsedRealtimeNanos()).also { lastNagGeneration = it }
        }
    )
    // The occurrence whose notification the foreground service is bound to.
    private var foregroundId: String? = null
    // Overdue soft nags kept off the shade by [ShadeBudget]: not posted, not nagging,
    // and not in [active], so every path that re-posts from [active] leaves them alone.
    // They stay in [AlarmStore], so [ensureNags] and [fillFreedSlot] can bring them back,
    // and the overflow summary counts them. Rebuilt by every [ensureNags] pass.
    private val heldBack = LinkedHashSet<String>()
    // The soft nags holding a slot in the shade budget, with when each came due. Not
    // the same as the soft nags in [active]: a fresh process tracks only what it
    // posted itself, while nags an earlier process posted are still on screen.
    private val shadeShown = LinkedHashMap<String, Long>()
    // Whether [shadeShown] and [heldBack] have been worked out in this process.
    private var budgetKnown = false

    private val nm get() = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    override fun onBind(intent: Intent?): IBinder? = null

    /**
     * Re-raises the alarm surface whenever the screen comes back on while an alarm
     * is ringing.
     *
     * Locking the phone mid-alarm used to lose the surface: the activity is no
     * longer top when the keyguard appears, and the notification's full-screen
     * intent only fires at post time, so it never came back. The alarm kept ringing
     * with no way to stop it short of unlocking and hunting for the app: the exact
     * fumbling this app exists to prevent, at the worst possible moment.
     *
     * `ACTION_SCREEN_ON` covers waking to the lock screen (AlarmActivity sets
     * `showWhenLocked`, so it draws over the keyguard) and `ACTION_USER_PRESENT`
     * covers the unlock itself, so the surface is there either way.
     */
    private val screenReceiver = object : android.content.BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            // The front of the queue: only what the surface *opens* on, since it pages
            // through the rest (see AlarmActivity).
            val ringing = active.values.firstOrNull { it.alarm && alarmIds.contains(it.occurrenceId) } ?: return
            // force: the screen may still register as non-interactive here, and the
            // whole point is that this must not be gated.
            //
            // keepPage: waking the screen is not a request for a particular reminder.
            // Without it, a surface already up would page back to the front of the
            // queue on every screen-on and unlock, so reading page 3 and letting the
            // screen time out would silently return the user to page 1.
            presentAlarmSurface(ringing, force = true, keepPage = true)
        }
    }

    override fun onCreate() {
        super.onCreate()
        // Watch for Android Auto projection so nags can mirror into the car (this is
        // the universal notification poster, so arming it here covers every process).
        CarProjection.init(this)
        callAudioMonitor = CallAudioMonitor(this) { reconcileCallAudio() }.also { it.start() }
        androidx.core.content.ContextCompat.registerReceiver(
            this,
            screenReceiver,
            android.content.IntentFilter().apply {
                addAction(Intent.ACTION_SCREEN_ON)
                addAction(Intent.ACTION_USER_PRESENT)
            },
            androidx.core.content.ContextCompat.RECEIVER_NOT_EXPORTED
        )
    }

    /** Persist only waiting alarm specs, preserving an offline escalation's full fidelity. */
    private fun persistDeferredAlarms() {
        DeferredAlarmStore.replace(this, deferredAlarms.all())
    }

    /** Rebuild pending alarms after service/process death, without losing notification actions. */
    private fun restoreDeferredAlarms() {
        for (spec in DeferredAlarmStore.all(this)) {
            if (spec.occurrenceId !in active) {
                deferredAlarms.defer(spec)
                startAlarm(spec, silent = true)
            }
        }
    }

    /**
     * Suspend alarm presentation during communication, then resume every unhandled
     * alarm once.
     *
     * Only alarms change channel for a call, and only on the call's start and end: a
     * channel cannot change in place, so each move is a cancel + re-post, which the
     * user sees as the row vanishing and coming back. Soft nags already play no sound
     * and no vibration during a call, so they stay where they are; one that alerts
     * during the call is posted silently instead ([heldByCall]). Anything that
     * switches the audio mode counts as a call (a voice note, a VoIP app), and moving
     * every row on each switch made the whole shade blink. Found while investigating
     * GitHub issue #56, but not known to be its cause.
     */
    private fun reconcileCallAudio() {
        if (active.isEmpty()) return
        val busy = CallAudioMonitor.isBusy(this)
        val wasBusy = callAudioBusy
        callAudioBusy = busy
        if (busy) {
            stopSound()
            val alarms = active.values.filter { it.alarm }
            for (spec in alarms) {
                deferredAlarms.defer(spec)
                ringingSpecs.remove(spec.occurrenceId)
            }
            persistDeferredAlarms()
            dismissAlarmSurface(null)
            // At the call's start, move each alarm to the quiet call channel, unless it
            // is already there (restored there in a process started during the call).
            // A call already under way leaves the shade alone.
            if (!wasBusy) {
                for (spec in alarms) {
                    if (postedChannel(spec.occurrenceId) == CHANNEL_CALL_DEFERRED) continue
                    repostOnChannel(spec.occurrenceId, spec, null)
                }
            }
            return
        }

        // An alarm that nothing can show keeps waiting after the call as well; opening
        // the app releases it (see holdUnseenAlarms).
        val waiting = deferredAlarms.resume(mustWait = !alarmCanShow())
        for (spec in waiting) ringingSpecs[spec.occurrenceId] = spec
        // Android keeps a notification's original channel on an in-place update, so
        // take each waiting alarm down before startAlarm below posts it again on the
        // alarm channel; otherwise the quiet call channel would stick.
        for (spec in waiting) {
            if (isPosted(spec.occurrenceId)) cancelForRepost(spec.occurrenceId)
        }
        giveHeldBanners()
        // Nags this process does not track (left showing by a process that died during
        // the call, or by an older version that moved every nag for a call) can still
        // be on the quiet call channel; ensureNags moves them back.
        if (wasBusy) ensureNags()
        // Call-end is a deliberate resume, so a recent pre-call ring must not debounce it.
        for (spec in waiting) {
            AlarmStore.clearSounded(this, spec.occurrenceId)
            startAlarm(spec)
        }
    }

    /**
     * At a call's end, give each soft nag that alerted during the call the banner it
     * was posted without. Only a new post pops a banner, so each is cancelled and
     * re-posted; nothing else in the shade is touched. A minimized nag never pops a
     * banner, so it stays as it is.
     */
    private fun giveHeldBanners() {
        val held = heldByCall.toList()
        heldByCall.clear()
        var reposted = false
        for (id in held) {
            val spec = active[id] ?: continue
            if (spec.alarm) continue
            if (channelFor(spec) == CHANNEL_MINIMIZED) continue
            quietPosted.remove(id)
            repostOnChannel(id, spec, null)
            reposted = true
        }
        if (reposted) updateGroupSummary()
    }

    private fun notifId(occurrenceId: String): Int = occurrenceId.hashCode()

    /** Whether posted notifications are actually visible to the user. When false
     *  (POST_NOTIFICATIONS denied), the alarm's shade surface never appears, so the
     *  full-screen activity becomes the only way to identify and stop it. */
    private fun notificationsVisible(): Boolean = NotificationManagerCompat.from(this).areNotificationsEnabled()

    /**
     * Whether a ringing alarm would have anything on screen to identify and stop it: its
     * notification, or the alarm screen this service can open.
     *
     * When neither is possible (notifications off, and from Android 15 no "display over
     * other apps" while Persistent is not on screen), the alarm waits silently in
     * [deferredAlarms] instead of ringing, because an alarm must never ring with nothing
     * visible. Opening the app makes the screen available and releases it.
     */
    private fun alarmCanShow(): Boolean =
        AlarmWait.canShow(notificationsVisible(), canLaunchFromBackground(), appOnScreen())

    /**
     * Whether one of this app's activities is in the foreground. Android lets an app on
     * screen open its own activities freely, so the alarm screen can be shown then even
     * without "display over other apps".
     */
    private fun appOnScreen(): Boolean {
        val state = android.app.ActivityManager.RunningAppProcessInfo()
        android.app.ActivityManager.getMyMemoryState(state)
        return state.importance <= android.app.ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
    }

    /**
     * Put every ringing alarm back to waiting, silently, when its screen has just gone
     * (Home, Recents, screen off) and nothing else can show it: without this it would ring
     * on with nothing visible until the user found the app again. The app being on screen
     * is not consulted, because Android may still report it in front for a moment after
     * the screen left. Returns whether anything was held.
     */
    private fun holdUnseenAlarms(): Boolean {
        if (!AlarmWait.holdWhenScreenLeaves(notificationsVisible(), canLaunchFromBackground())) return false
        val ringing = ringingAlarms()
        if (ringing.isEmpty()) return false
        stopSound()
        for (spec in ringing) {
            deferredAlarms.defer(spec)
            ringingSpecs.remove(spec.occurrenceId)
        }
        persistDeferredAlarms()
        // Close the emptied screen, so returning to it through Recents shows nothing stale.
        dismissAlarmSurface(null)
        android.util.Log.i("PersistAlarm", "alarm screen left with nothing else to show ${ringing.size} alarm(s): waiting silently")
        return true
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Restore before handling actions so a cold-start Done/Snooze can clear a deferred alarm.
        restoreDeferredAlarms()
        when (intent?.action) {
            ACTION_START -> {
                val occurrenceId = intent.getStringExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID) ?: return START_STICKY
                startAlarm(
                    AlarmSpec(
                        occurrenceId = occurrenceId,
                        fireAtMs = 0,
                        title = intent.getStringExtra("title") ?: NativeText.text(this, "Reminder"),
                        body = intent.getStringExtra("body") ?: "",
                        bodyTemplate = intent.getStringExtra("bodyTemplate") ?: "",
                        baseBody = intent.getStringExtra("baseBody") ?: "",
                        soundIntervalSeconds = intent.getIntExtra("soundIntervalSeconds", 0),
                        alarm = intent.getBooleanExtra("alarm", false),
                        ongoing = intent.getBooleanExtra("ongoing", true),
                        soundUri = intent.getStringExtra("soundUri") ?: "",
                        soundTitle = intent.getStringExtra("soundTitle") ?: "",
                        nagSoundUri = intent.getStringExtra("nagSoundUri") ?: "",
                        nagSoundTitle = intent.getStringExtra("nagSoundTitle") ?: "",
                        reminderId = intent.getStringExtra("reminderId") ?: "",
                        canSilence = intent.getBooleanExtra("canSilence", false),
                        shadeProminence = intent.getStringExtra("shadeProminence") ?: "INHERIT",
                        unscheduled = intent.getBooleanExtra("unscheduled", false),
                        editedAtMs = intent.getLongExtra("editedAtMs", 0L),
                        confirmDone = intent.getBooleanExtra("confirmDone", true)
                    )
                )
            }
            ACTION_STOP -> {
                val occurrenceId = intent.getStringExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID)
                if (occurrenceId != null) {
                    clear(occurrenceId)
                } else {
                    // Only stopAll (sign-out or an account change) stops without an id.
                    cancelOrphanedReminderRows()
                    clearAll()
                }
            }
            ACTION_PROMPT_CONFIRM -> {
                val occurrenceId = intent.getStringExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID) ?: return START_STICKY
                setConfirming(occurrenceId, true)
            }
            ACTION_CANCEL_CONFIRM -> {
                val occurrenceId = intent.getStringExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID) ?: return START_STICKY
                setConfirming(occurrenceId, false)
            }
            ACTION_SILENCE -> {
                val occurrenceId = intent.getStringExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID) ?: return START_STICKY
                silenceOccurrence(occurrenceId)
            }
            ACTION_SNOOZE_LOCAL -> {
                val occurrenceId = intent.getStringExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID) ?: return START_STICKY
                snoozeLocal(occurrenceId, intent.getIntExtra(EXTRA_SNOOZE_MINUTES, DEFAULT_SNOOZE_MINUTES))
            }
            ACTION_APPEARANCE -> {
                // In-place cosmetic refresh: never cancel, reorder, re-alert, or touch audio.
                if (active.isEmpty()) {
                    startForegroundOrPost(SENTINEL_ID, placeholderNotification(), postIfRefused = false)
                    clearAll()
                } else {
                    refreshAppearanceNotifications()
                }
            }
            ACTION_RESTYLE -> {
                // The device-default prominence changed (already persisted by the
                // caller). Re-post live notifications so the new channel applies now.
                if (active.isEmpty()) {
                    startForegroundOrPost(SENTINEL_ID, placeholderNotification(), postIfRefused = false)
                    clearAll()
                } else {
                    restyleActive()
                }
            }
            ACTION_REFRESH -> {
                // A resync may have edited a live reminder (rename, body, or
                // per-reminder shade prominence); re-post any active notification
                // whose text or channel changed.
                if (active.isEmpty()) {
                    startForegroundOrPost(SENTINEL_ID, placeholderNotification(), postIfRefused = false)
                    clearAll()
                } else {
                    refreshActive()
                }
            }
            ACTION_RESHOW -> {
                // The user swiped a notification away (Android 14+ allows this for
                // foreground services). None are acknowledged, so re-post *all* the
                // active ones: when several are swiped together only one delete
                // intent may reach us, but every reminder must come back.
                if (active.isEmpty()) {
                    // Satisfy the FGS start contract, then stop cleanly.
                    startForegroundOrPost(SENTINEL_ID, placeholderNotification(), postIfRefused = false)
                    clearAll()
                } else {
                    repostActive()
                }
            }
            ACTION_MIRROR_CAR -> {
                // Android Auto just connected. Only the nags that are actually happening
                // gain the car form; the backlog is left alone (see mirrorEligibleToCar).
                if (active.isEmpty()) {
                    startForegroundOrPost(SENTINEL_ID, placeholderNotification(), postIfRefused = false)
                    clearAll()
                } else {
                    mirrorEligibleToCar()
                }
            }
            ACTION_MIRROR_CAR_ALL -> {
                // The user opened the app ON the head unit, which is a request to see
                // everything, so the whole standing backlog gets its car form, not just
                // what happened to alert since the connection came up.
                if (active.isEmpty()) {
                    startForegroundOrPost(SENTINEL_ID, placeholderNotification(), postIfRefused = false)
                    clearAll()
                } else {
                    if (carRequestedSince != CarProjection.projectingSince) {
                        carRequested.clear()
                        carRequestedSince = CarProjection.projectingSince
                    }
                    carRequested.addAll(active.keys)
                    android.util.Log.i("PersistAlarm", "car list opened: mirroring ${active.size} nag(s)")
                    mirrorEligibleToCar()
                }
            }
            ACTION_ENSURE -> ensureNags()
            // Nothing to do here: reconcileCallAudio below rings any alarm that was
            // waiting for a way to be shown, now that the app is open.
            ACTION_RELEASE_WAITING -> Unit
            ACTION_SURFACE_LEFT -> {
                // Skip the reconcile below: Android can still report the app on screen
                // for a moment, which would ring the alarm again straight away.
                if (holdUnseenAlarms()) return START_STICKY
            }
            ACTION_NAG -> deliverNag(
                intent.getStringExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID),
                intent.getLongExtra(NagWakeups.EXTRA_GENERATION, 0)
            )
        }
        reconcileCallAudio()
        return START_STICKY
    }

    /**
     * Re-post any overdue soft nag whose notification isn't currently showing:
     * SILENTLY (no sound), so a nag that vanished because the process/foreground
     * service was killed comes back and stays until Done, without re-alerting on
     * every check. Alarms/escalations are excluded (they must ring, not appear
     * quietly): the fire path handles those. Reads the persisted [AlarmStore] so it
     * works offline and after a cold restart. Idempotent: already-showing nags are
     * left untouched, so it never re-sounds or reorders them.
     *
     * "Currently showing" is judged against the OS's ACTUAL posted notifications,
     * not the in-memory `active` map: Android can remove a notification without
     * telling the app (while the process lives on), and trusting memory would then
     * skip the re-post forever; a nag gone for days with the service convinced it
     * was still on screen.
     */
    private fun ensureNags() {
        ensureChannels()
        val now = System.currentTimeMillis()
        // What the shade actually shows right now, and with what text: read from the
        // OS (fall back to memory pre-M). Judging against the OS (not the in-memory
        // `active` map) matters twice: Android can drop a notification without telling
        // us, and (after a background sync in a fresh process) `active` is empty, so
        // only the OS knows a stale-titled nag is still up (a reminder renamed on the
        // web while the app was closed).
        val posted = HashMap<Int, PostedNag>()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            for (sbn in nm.activeNotifications) {
                val e = sbn.notification.extras
                posted[sbn.id] = PostedNag(
                    title = e?.getCharSequence(android.app.Notification.EXTRA_TITLE)?.toString() ?: "",
                    body = e?.getCharSequence(android.app.Notification.EXTRA_TEXT)?.toString() ?: "",
                    channelId = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) sbn.notification.channelId else null,
                    group = postedGroup(sbn.notification.group),
                    groupKnown = true
                )
            }
        } else {
            for (id in active.keys) active[id]?.let { posted[notifId(id)] = PostedNag(it.title, it.body, null) }
        }
        val due = AlarmStore.all(this).filter {
            isDueSoftNag(it, now) &&
                // ...and NOT something that is ringing as an escalation right now.
                //
                // An escalation fires as a separate `::esc` alarm but upgrades the BASE
                // occurrence in place, and `AlarmReceiver` consumes only the `::esc`
                // store entry. The base entry left behind still says `alarm = false`: it
                // is this firing's *pre-escalation* form, and from the moment the
                // escalation rings it is stale about the one thing this filter asks.
                //
                // Re-posting from it demotes a ringing alarm to a soft nag (it drops out
                // of `alarmIds`/`ringingSpecs`, so the full-screen surface closes and
                // `screenReceiver` will not raise it again, and its notification loses the
                // alarm channel) while `MediaPlayer` keeps looping, because a silent
                // re-assert returns before the sound block. An alarm ringing with no
                // surface and a soft notification is the one outcome this service must
                // never produce.
                //
                // A resync normally papers over it (the server flips the occurrence to
                // ESCALATED and then sends `alarm = true`), but offline that correction
                // never arrives, and offline is exactly what the on-device escalation
                // exists for, with this pass still running on the ~15-minute worker
                // cadence. So the live state decides, not the store.
                //
                // In a fresh process `active` is empty, which is the correct answer
                // there: nothing is ringing in it, and no sound is playing either.
                active[it.occurrenceId]?.alarm != true
        }
        // Keep the shade inside Android's per-app limit (see ShadeBudget): decide once,
        // for the whole pass, which soft nags are shown, and take the rest down first.
        // Posting past the limit is refused, and a refused nag looked missing to the
        // next pass, which posted it again: that loop is what froze the app.
        val shownIds = applyShadeBudget(due, posted)
        for (spec in due) {
            if (spec.occurrenceId !in shownIds) continue
            val shown = posted[notifId(spec.occurrenceId)]
            // Re-post if it's missing entirely, OR its title/body drifted from the
            // store (a web edit the worker just pulled). alertOnce keeps the update
            // silent, so refreshing text never re-alerts.
            val drifted = shown != null && (shown.title != spec.title || shown.body != spec.body)
            // ...OR it sits on the wrong channel. Soft nags no longer move for a call,
            // but one can still be left on the quiet call channel: an alarm waiting out
            // a call whose process died before it was handled, or a nag posted by an
            // older version that moved every nag for a call. The new process does not
            // track it, so nothing else moves it back, and it stayed in the shade's
            // silent section for good. Only for nags this process does not track: a live
            // one never leaves its channel for a call, and the shade can still report a
            // just-moved notification's old channel for a moment.
            val wrongChannel = spec.occurrenceId !in active &&
                shown?.channelId != null && shown.channelId != channelFor(spec)
            // ...OR it sits in the wrong stack: posted by an older version that stacked
            // every reminder together (an app update leaves those notifications up), or
            // before the reminder gained or lost its schedule. Same limit as above.
            val wrongGroup = spec.occurrenceId !in active &&
                shown != null && shown.groupKnown && shown.group != groupFor(spec)
            if (shown != null && !drifted && !wrongChannel && !wrongGroup) continue
            android.util.Log.i(
                "PersistAlarm",
                "ensureNags repost occ=${spec.occurrenceId} missing=${shown == null} drifted=$drifted " +
                    "wrongChannel=$wrongChannel wrongGroup=$wrongGroup"
            )
            // An in-place update cannot move a notification's channel, so cancel it
            // first and mark the re-post quiet here: Android applies the cancel
            // asynchronously, so startAlarm may still see it posted. startAlarm keeps
            // the mark unless this phone never showed it (then it alerts as new). A
            // group move takes the same route, so it never depends on an in-place
            // update carrying the notification out of its old stack.
            if (wrongChannel || wrongGroup) {
                cancelForRepost(spec.occurrenceId)
                quietPosted.add(spec.occurrenceId)
            }
            startAlarm(spec, silent = true)
            posted.remove(notifId(spec.occurrenceId))
        }
        retireLegacySummary(posted)
        // Guarantee the foreground-start contract (we're started via
        // startForegroundService).
        bindForegroundOrStop()
    }

    /**
     * Start tracking a soft nag that an earlier process posted and this one does not
     * know, so a button on it works: after the process dies, its notifications stay in
     * the shade while [active] starts empty, and Done's first tap (the confirm prompt)
     * used to do nothing at all. Re-asserted quietly from [AlarmStore], as [ensureNags]
     * would. Returns the live spec, or null when it is not a stored, posted soft nag.
     */
    private fun adoptPosted(occurrenceId: String): AlarmSpec? {
        val stored = AlarmStore.find(this, occurrenceId) ?: return null
        if (!isDueSoftNag(stored, System.currentTimeMillis()) || !isPosted(occurrenceId)) return null
        android.util.Log.i("PersistAlarm", "adopting a nag posted by an earlier process occ=$occurrenceId")
        // It is on screen and the user is acting on it: it keeps its slot even if the
        // budget would rank it out. The next ensureNags pass settles the count.
        ensureBudgetKnown()
        shadeShown[occurrenceId] = dueAtOf(stored)
        if (heldBack.remove(occurrenceId)) updateOverflowSummary()
        startAlarm(stored, silent = true)
        return active[occurrenceId]
    }

    /** Whether [spec] is an overdue soft nag (not an alarm, not an escalation timer). */
    private fun isDueSoftNag(spec: AlarmSpec, now: Long): Boolean =
        !spec.alarm && spec.fireAtMs <= now && !spec.occurrenceId.endsWith(AlarmReceiver.ESC_SUFFIX)

    /**
     * When [spec] came due, for ranking it against the shade budget: its stored fire
     * time, so a nag's follow-ups (which re-stamp [postedAt]) do not make it look newer
     * than one that came due later. A spec from a push carries no fire time (0): it is
     * ranked by when it was posted, or as arriving now.
     */
    private fun dueAtOf(spec: AlarmSpec): Long =
        spec.fireAtMs.takeIf { it > 0 } ?: postedAt[spec.occurrenceId] ?: System.currentTimeMillis()

    /** The overdue soft nags in [AlarmStore] that compete for the shade budget. */
    private fun dueSoftNags(): List<AlarmSpec> {
        val now = System.currentTimeMillis()
        // An escalation ringing now is an alarm, whatever its stored base entry says
        // (see ensureNags).
        return AlarmStore.all(this).filter { isDueSoftNag(it, now) && active[it.occurrenceId]?.alarm != true }
    }

    /**
     * Decide, without posting anything, which soft nags hold a slot in the shade
     * ([shadeShown]) and which are held back ([heldBack]), from the overdue [due] specs
     * and the live soft nags.
     *
     * @return the ids that hold a slot.
     */
    private fun decideShadeBudget(due: List<AlarmSpec>): Set<String> {
        val candidates = LinkedHashMap<String, ShadeBudget.Candidate>()
        for (spec in due) candidates[spec.occurrenceId] = ShadeBudget.Candidate(spec.occurrenceId, dueAtOf(spec))
        for (spec in active.values) {
            if (spec.alarm) continue
            candidates[spec.occurrenceId] = ShadeBudget.Candidate(spec.occurrenceId, dueAtOf(spec))
        }
        val limit = ShadeBudget.softLimit(active.values.count { it.alarm })
        val shown = ShadeBudget.visible(candidates.values, limit).toSet()

        shadeShown.clear()
        heldBack.clear()
        for ((id, candidate) in candidates) {
            if (id in shown) shadeShown[id] = candidate.dueAtMs else heldBack.add(id)
        }
        budgetKnown = true
        return shown
    }

    /**
     * Make sure [shadeShown] and [heldBack] describe the shade. A fresh process knows
     * neither until its first [ensureNags] pass; deciding from the store is enough for
     * counting, and the next pass corrects what is actually posted.
     */
    private fun ensureBudgetKnown() {
        if (!budgetKnown) decideShadeBudget(dueSoftNags())
    }

    /**
     * Settle which soft nags this [ensureNags] pass shows, and take every other one
     * down: a live one leaves [active], and one only the shade still shows (posted by
     * an earlier process) is cancelled and dropped from [posted]. Rebuilds the overflow
     * summary.
     *
     * @return the ids of the soft nags to show.
     */
    private fun applyShadeBudget(due: List<AlarmSpec>, posted: MutableMap<Int, PostedNag>): Set<String> {
        val shown = decideShadeBudget(due)
        var heldLive = false
        for (id in heldBack.toList()) {
            if (id in active) heldLive = true
            // Only what is live or on screen needs taking down; for the rest, being
            // in [heldBack] is enough, and hundreds of no-op cancels are not free.
            val onScreen = posted.remove(notifId(id)) != null
            if (id in active || onScreen) holdBack(id)
        }
        // The overflow summary stands for them, so they return quietly (see holdBack).
        AlarmStore.markShownAll(this, heldBack)
        if (heldBack.isNotEmpty()) {
            android.util.Log.i("PersistAlarm", "shade budget: showing ${shown.size}, holding back ${heldBack.size}")
        }
        // Only when a live nag left a stack: in a fresh process `active` is empty, and
        // recounting from it would cancel the stacks' summaries, which takes their
        // children down too (see updateSummary).
        if (heldLive) updateGroupSummary()
        updateOverflowSummary()
        return shown
    }

    /**
     * Whether [spec] may be shown, run before [startAlarm] tracks it. Alarms and nags
     * that already hold a slot always may. A new soft nag fits while the budget has
     * room; a genuine fire also makes room by holding back the oldest shown nag (the
     * newest belongs on screen), while a quiet restore that does not fit is held back
     * itself.
     */
    private fun admitToShade(spec: AlarmSpec, silent: Boolean): Boolean {
        val id = spec.occurrenceId
        if (spec.alarm) {
            // An alarm is never capped, and does not use a soft slot while it rings.
            shadeShown.remove(id)
            if (heldBack.remove(id)) updateOverflowSummary()
            return true
        }
        if (id in active) return true
        ensureBudgetKnown()
        if (id in shadeShown) return true

        val limit = ShadeBudget.softLimit(active.values.count { it.alarm })
        val evict = ShadeBudget.evictFor(shadeShown.map { ShadeBudget.Candidate(it.key, it.value) }, limit)
        if (evict == null || !silent) {
            if (evict != null) holdBack(evict)
            shadeShown[id] = dueAtOf(spec)
            heldBack.remove(id)
            updateOverflowSummary()
            return true
        }
        holdBack(id)
        updateOverflowSummary()
        return false
    }

    /**
     * Take a soft nag off the shade to stay within the budget, keeping it in
     * [AlarmStore] (and its escalation timer armed) so it can return. Unlike [clear],
     * nothing about the reminder itself changes: it is only not shown for now. It is
     * marked shown, since the overflow summary stands for it, so it returns quietly.
     */
    private fun holdBack(occurrenceId: String) {
        if (active.remove(occurrenceId) != null) {
            confirming.remove(occurrenceId)
            postedAt.remove(occurrenceId)
            alertedAt.remove(occurrenceId)
            heldByCall.remove(occurrenceId)
            quietPosted.remove(occurrenceId)
            activeIds.remove(occurrenceId)
            android.util.Log.i("PersistAlarm", "shade budget: held back occ=$occurrenceId")
        }
        nagLoops.remove(occurrenceId)
        cancelForRepost(occurrenceId)
        shadeShown.remove(occurrenceId)
        heldBack.add(occurrenceId)
        AlarmStore.markShown(this, occurrenceId)
        // The foreground service lost its notification if it was this one.
        if (foregroundId == null) active.values.lastOrNull()?.let { bindForeground(it) }
    }

    /**
     * Fill a slot that [clear] just freed: show the newest held-back nag, quietly,
     * since it is not new, only newly visible. In a fresh process the slot owners are
     * only known from the store, so every one of them not posted yet is shown.
     */
    private fun fillFreedSlot() {
        val now = System.currentTimeMillis()
        if (!budgetKnown) {
            ensureBudgetKnown()
            AlarmStore.markShownAll(this, heldBack)
            val postedIds = postedNotificationIds()
            val stored = AlarmStore.all(this).associateBy { it.occurrenceId }
            for (id in shadeShown.keys.toList()) {
                if (id in active || notifId(id) in postedIds) continue
                stored[id]?.takeIf { isDueSoftNag(it, now) }?.let { startAlarm(it, silent = true) }
            }
            return
        }
        if (heldBack.isEmpty()) return
        // One read of the store: a Done tap runs this on the main thread.
        val stored = AlarmStore.all(this).associateBy { it.occurrenceId }
        val waiting = heldBack.mapNotNull { id -> stored[id]?.takeIf { isDueSoftNag(it, now) } }
        // Forget ones gone from the store (done elsewhere, or a resync dropped them).
        heldBack.retainAll(waiting.map { it.occurrenceId }.toSet())
        val newest = ShadeBudget.visible(waiting.map { ShadeBudget.Candidate(it.occurrenceId, dueAtOf(it)) }, 1)
            .firstOrNull() ?: return
        startAlarm(waiting.first { it.occurrenceId == newest }, silent = true)
    }

    /** The ids the OS reports posted for this app; empty where it cannot be asked (before Android 6). */
    private fun postedNotificationIds(): Set<Int> =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) nm.activeNotifications.map { it.id }.toSet()
        else active.keys.map { notifId(it) }.toSet()

    /**
     * Post or cancel the one summary counting the nags held back by the shade budget.
     * Ungrouped and quiet: it says the list is longer than the shade, it is not a
     * reminder. Tapping it opens the app, whose Current list shows every one.
     */
    private fun updateOverflowSummary() {
        val count = heldBack.size
        if (count == 0) {
            nm.cancel(OVERFLOW_SUMMARY_ID)
            return
        }
        ensureChannels()
        val open = PendingIntent.getActivity(
            this,
            OVERFLOW_SUMMARY_ID,
            Intent(this, MainActivity::class.java)
                .setAction(Intent.ACTION_MAIN)
                .putExtra(RequestNotifier.EXTRA_OPEN_PATH, "/")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val summary = NotificationCompat.Builder(this, CHANNEL_NORMAL)
            .setContentTitle(NativeText.text(this, "More reminders are waiting"))
            .setContentText(NativeText.text(this, "Not shown here: {{count}}. Open the app to see them all.", mapOf("count" to count)))
            .setSmallIcon(R.drawable.ic_stat)
            .setColor(AlarmAppearance.palette(this).accent)
            .setContentIntent(open)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            // Below every reminder: the shade orders by sort key within a section.
            .setSortKey("~")
            .setOngoing(true)
            .build()
        nm.notify(OVERFLOW_SUMMARY_ID, summary)
    }

    /**
     * Cancel the summary an older version posted for its single shared stack, once
     * nothing is left in that stack. [remaining] is what the shade showed minus what
     * this pass just re-posted elsewhere. Cancelling a summary also cancels every
     * child still in its group (see [updateSummary]), so while anything else (an alarm
     * from before the update) still sits there, the summary stays for a later pass.
     */
    private fun retireLegacySummary(remaining: Map<Int, PostedNag>) {
        val summary = remaining[LEGACY_SUMMARY_ID] ?: return
        if (!summary.groupKnown) return
        val children = remaining.filterKeys { it != LEGACY_SUMMARY_ID }.values
        if (children.any { it.group == LEGACY_GROUP_KEY }) return
        nm.cancel(LEGACY_SUMMARY_ID)
    }

    /**
     * Make [notification] the service's foreground notification, without crashing when
     * Android refuses.
     *
     * Android 12+ refuses `startForeground` while the app is in the background unless
     * it follows a `startForegroundService` (a fired alarm, a nag wake-up, a
     * notification action). Some paths run outside that window: the call-audio
     * callback restyles live notifications when a call starts or ends, and a restyle
     * has to drop foreground and take it back to move a notification's channel. The
     * refusal used to be an uncaught exception that killed the process, ringing alarm
     * included. Now the notification is posted normally instead (when
     * [postIfRefused]), so it stays visible, and the service regains foreground at its
     * next `startForegroundService` entry, such as the next nag wake-up.
     *
     * Pass `postIfRefused = false` for the placeholder, which is only there to satisfy
     * the foreground contract and must never be left behind on its own.
     * Returns whether the service is now in the foreground with this notification.
     */
    // The service declares foregroundServiceType="specialUse" in AndroidManifest.additions.xml,
    // which both flavors' merged manifests carry; lint's ForegroundServiceType misses it on direct.
    @SuppressLint("ForegroundServiceType")
    private fun startForegroundOrPost(id: Int, notification: Notification, postIfRefused: Boolean = true): Boolean {
        try {
            startForeground(id, notification)
            return true
        } catch (error: IllegalStateException) {
            val refused = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                error is android.app.ForegroundServiceStartNotAllowedException
            if (!refused) throw error
            android.util.Log.w("PersistAlarm", "foreground refused in the background; posting id=$id normally", error)
            if (postIfRefused) nm.notify(id, notification)
            return false
        }
    }

    /**
     * Satisfy the foreground-start contract of a startForegroundService call: rebind
     * to a live notification, or, when there is nothing to show at all, post the
     * placeholder and stop cleanly. Returns whether anything is live.
     */
    private fun bindForegroundOrStop(): Boolean {
        val fg = foregroundId?.let { active[it] }
        if (fg != null) {
            startForegroundOrPost(notifId(fg.occurrenceId), buildNotification(fg))
            updateGroupSummary()
            return true
        }
        startForegroundOrPost(SENTINEL_ID, placeholderNotification(), postIfRefused = false)
        clearAll()
        return false
    }

    /**
     * A follow-up nag's wake-up arrived ([NagWakeups]). Always satisfies the
     * foreground contract (the receiver used startForegroundService), and does so
     * before the nag itself so the alerting post is the last write to the shade.
     *
     * In a live service the loop decides: a current wake-up nags and schedules the
     * next, a stale one (interval edited, nag cleared) is ignored. In a fresh process
     * nothing is tracked, because the alarm outlived the process that set it. Then the
     * occurrence is rebuilt from [AlarmStore] when it is still a fired soft nag, it
     * nags now, and its schedule resumes from here. The store is the authority: Done,
     * remote dismiss and resync remove the entry and snooze moves it into the future,
     * while the notification itself may be gone because Android removes a foreground
     * notification along with its dead process.
     */
    private fun deliverNag(occurrenceId: String?, generation: Long) {
        if (occurrenceId == null) {
            bindForegroundOrStop()
            return
        }

        if (nagLoops.isTracking(occurrenceId)) {
            bindForegroundOrStop()
            nagLoops.fire(occurrenceId, generation)
            return
        }

        // Live but not nagging (an alarm, or nags turned off), or no longer a fired
        // soft nag at all: the wake-up is stale.
        val spec = if (active.containsKey(occurrenceId)) null else AlarmStore.find(this, occurrenceId)
        if (spec == null || !isFiredSoftNag(spec)) {
            NagWakeups.cancel(this, occurrenceId)
            bindForegroundOrStop()
            return
        }

        android.util.Log.i("PersistAlarm", "nag restored in a fresh process occ=$occurrenceId")
        // Rebuild the in-memory state, repost the notification quietly and re-arm the
        // schedule; then deliver the follow-up that was due.
        startAlarm(spec, silent = true)
        bindForegroundOrStop()
        // Held back by the shade budget: it is not shown, so it does not nag either.
        if (occurrenceId !in active) {
            NagWakeups.cancel(this, occurrenceId)
            return
        }
        reNotify(occurrenceId)
    }

    /** Whether [spec] is a soft nag with follow-ups that has already fired (not snoozed into the future). */
    private fun isFiredSoftNag(spec: AlarmSpec): Boolean =
        !spec.alarm && spec.soundIntervalSeconds > 0 && spec.fireAtMs <= System.currentTimeMillis() &&
            !spec.occurrenceId.endsWith(AlarmReceiver.ESC_SUFFIX)

    /**
     * Cancel + re-post one live notification on a specific channel (null = the
     * spec's own channel). A notification's channel can't change via an in-place
     * notify(); the foreground-bound one is detached first so the service survives
     * the swap (same pattern as restyleActive).
     */
    private fun repostOnChannel(occurrenceId: String, spec: AlarmSpec, channelOverride: String?) {
        val notif = buildNotification(spec, channelOverride)
        if (foregroundId == occurrenceId) {
            stopForeground(STOP_FOREGROUND_DETACH)
            nm.cancel(notifId(occurrenceId))
            startForegroundOrPost(notifId(occurrenceId), notif)
        } else {
            nm.cancel(notifId(occurrenceId))
            nm.notify(notifId(occurrenceId), notif)
        }
        scheduleShadeCheck()
    }

    private fun startAlarm(spec: AlarmSpec, silent: Boolean = false) {
        ensureChannels()
        if (!admitToShade(spec, silent)) return
        // An escalation of an unscheduled reminder leaves the Unscheduled stack (alarms
        // are never stacked). Read the old placement before `active` forgets it.
        val previous = active[spec.occurrenceId]
        val movesStack = previous != null && groupFor(previous) != groupFor(spec)
        active[spec.occurrenceId] = spec
        nagLoops.update(spec.occurrenceId, if (spec.alarm) 0 else spec.soundIntervalSeconds)
        // Stamp the post time on first fire and keep it across incidental re-posts
        // (swipe-reshow / re-bind / restyle), so the shade (which orders by `when`)
        // isn't reshuffled by bookkeeping. A real nag deliberately re-stamps it
        // (reNotify): whatever fired or nagged most recently belongs on top.
        postedAt.getOrPut(spec.occurrenceId) { System.currentTimeMillis() }
        // A genuine fire, as opposed to the silent keep-alive re-assert that only
        // maintains an already-showing nag. Stamped BEFORE the notification is built,
        // because it's what tells buildNotification whether this nag belongs in the car.
        if (!silent) alertedAt[spec.occurrenceId] = System.currentTimeMillis()
        activeIds.add(spec.occurrenceId)
        if (spec.alarm) alarmIds.add(spec.occurrenceId) else alarmIds.remove(spec.occurrenceId)
        // Keep the surface's view of what is ringing in step. Re-put rather than
        // put-if-absent so a re-fire refreshes the text, and remove on the non-alarm
        // branch so a downgraded firing leaves the queue.
        // An alarm waits, silently, during a call or while nothing can show it.
        val deferred = AlarmWait.mustWait(
            alarm = spec.alarm,
            callBusy = CallAudioMonitor.isBusy(this),
            canShow = alarmCanShow(),
            restoringWaiting = silent && spec.occurrenceId in deferredAlarms,
        )
        if (deferred) deferredAlarms.defer(spec) else deferredAlarms.remove(spec.occurrenceId)
        persistDeferredAlarms()
        if (spec.alarm && !deferred) ringingSpecs[spec.occurrenceId] = spec
        else ringingSpecs.remove(spec.occurrenceId)
        // An escalation upgrades the base occurrence in place and arrives carrying
        // canSilence, so the live spec (not the pre-escalation one still in AlarmStore)
        // is the only place that knows this ring can be quieted back to a nag.
        if (spec.alarm && spec.canSilence) silenceableIds.add(spec.occurrenceId)
        else silenceableIds.remove(spec.occurrenceId)

        // A silent re-assert whose notification is gone (the keep-alive after process
        // death) is a new post to Android, so it must be explicitly quiet or it pops a
        // banner. Only when this phone already showed the reminder: if it never did
        // (it fell due while the app was closed and the push was missed), this restore
        // is its first appearance and keeps its banner. A notification still on screen
        // is updated in place, where alertOnce already keeps it quiet.
        val shownBefore = AlarmStore.wasShown(this, spec.occurrenceId)
        if (silent && shownBefore && !isPosted(spec.occurrenceId)) {
            quietPosted.add(spec.occurrenceId)
        } else if (!silent || !shownBefore) {
            // A genuine fire, or this phone's first showing of it: it should alert.
            quietPosted.remove(spec.occurrenceId)
        }
        // Either way, during a call that alert is held back until the call ends.
        if (!silent || !shownBefore) holdIfCallBusy(spec)
        // A stack move is a cancel + re-post rather than an in-place update, as in
        // refreshActive: otherwise the notification could stay in its old group, and
        // cancelling that group's emptied summary would take it down with it.
        // An alarm that has to wait out a call while its row is still up elsewhere (a
        // soft nag escalating mid-call: soft nags keep their own channel during a call)
        // moves to the quiet call channel the same way, since a channel cannot change
        // in place.
        val movesToCallChannel = deferred && isPosted(spec.occurrenceId) &&
            postedChannel(spec.occurrenceId) != CHANNEL_CALL_DEFERRED
        if (movesToCallChannel || (movesStack && isPosted(spec.occurrenceId))) {
            cancelForRepost(spec.occurrenceId)
            if (silent) quietPosted.add(spec.occurrenceId)
        }
        val notif = buildNotification(spec)
        if (foregroundId == null) {
            foregroundId = spec.occurrenceId
            startForegroundOrPost(notifId(spec.occurrenceId), notif)
        } else {
            nm.notify(notifId(spec.occurrenceId), notif)
        }
        AlarmStore.markShown(this, spec.occurrenceId)

        // A silent re-assert (ensureNags) only maintains the visible surface: it must
        // never ring, sound, or pop the full-screen alarm; the fire already happened.
        // De-dup the SOUND too: an occurrence can be triggered by both its on-device
        // alarm and a redundant server fire/escalate push within a minute or two, so the
        // gate skips a same-kind sound inside its window. An escalation (alarm after a
        // nag) is never a duplicate. The notification above still (re)posts, and the
        // intentional re-notify loop calls playNotificationSound directly.
        val now = System.currentTimeMillis()
        val decision = AlarmSoundGate.decide(
            last = AlarmStore.lastSounded(this, spec.occurrenceId),
            nowMs = now,
            alarm = spec.alarm,
            silent = silent,
            deferred = deferred,
        )
        android.util.Log.i(
            "PersistAlarm",
            "startAlarm occ=${spec.occurrenceId} silent=$silent sound=${decision.sound} surface=${decision.presentSurface} alarm=${spec.alarm} soundEmpty=${spec.soundUri.isEmpty()}"
        )
        if (decision.sound) {
            AlarmStore.markSoundedNow(this, spec.occurrenceId, now, alarm = spec.alarm)
            if (spec.alarm) ringTone(spec) else playNotificationSound(spec.soundUri, spec.soundTitle)
        }
        if (decision.presentSurface) {
            // If the shade notification can't be shown (POST_NOTIFICATIONS denied),
            // the full-screen surface is the ONLY thing that identifies the ringing
            // alarm and lets the user stop it, so force it up regardless of lock /
            // interactive state (AlarmActivity shows over the lock screen). Never let
            // an alarm ring with no visible, stoppable surface, even when its tone is
            // debounced, failed or muted.
            presentAlarmSurface(spec, force = !notificationsVisible())
        }
        updateGroupSummary()
        CarListRefresh.notifyChanged(this)
    }

    /**
     * Keep an alarm's controls on screen the way the system clock's alarm does.
     *
     * `setFullScreenIntent` only auto-launches [AlarmActivity] when the screen is
     * off or locked. When the device is unlocked and in active use, Android instead
     * shows a heads-up banner that collapses after a few seconds, leaving the alarm
     * ringing with its Done/Snooze controls buried in the notification shade. In
     * that one case we launch the activity ourselves so the surface stays up; the
     * lock-screen / screen-off case is already covered by the full-screen intent.
     *
     * `force` skips that gating: when the notification itself can't be shown there is
     * no full-screen intent to rely on, so we always launch the surface (it shows
     * over the lock screen); the alarm must never ring with nothing to stop it.
     *
     * **Android 15 (targetSdk 35) blocks this launch** unless the app is exempt from
     * the background-activity-launch rules: a foreground service alone no longer
     * qualifies, and the attempt is refused with `BAL_BLOCK` / "Background activity
     * launch blocked". Holding "display over other apps" (`SYSTEM_ALERT_WINDOW`) is
     * the exemption we rely on. It is a user-granted special access, so it can be
     * absent; in that case the launch would silently fail and the alarm would
     * degrade to a collapsing heads-up banner. We skip the attempt and log it rather
     * than pretend it worked; the locked/screen-off path still works via the
     * full-screen intent, which is not subject to BAL.
     */
    /**
     * Will [presentAlarmSurface] actually put the activity up for this fire?
     *
     * Decided before the notification is built, because the answer picks the
     * channel: when we are showing the full-screen surface ourselves, the shade
     * notification must not *also* pop a heads-up banner over it.
     */
    private fun willPresentAlarmSurface(spec: AlarmSpec): Boolean {
        if (CallAudioMonitor.isBusy(this)) return false
        if (!spec.alarm) return false
        val power = getSystemService(Context.POWER_SERVICE) as android.os.PowerManager
        val keyguard = getSystemService(Context.KEYGUARD_SERVICE) as android.app.KeyguardManager
        // Locked / screen-off is the full-screen intent's job, and it shows no
        // heads-up there anyway.
        if (!power.isInteractive || keyguard.isKeyguardLocked) return false
        return canLaunchAlarmActivity()
    }

    /** Whether this service may open the alarm screen right now (see [canLaunchFromBackground]). */
    private fun canLaunchAlarmActivity(): Boolean = canLaunchFromBackground() || appOnScreen()

    /** Whether the alarm screen can be opened while Persistent is not on screen. Android 15
     *  blocks that background launch unless "display over other apps" is granted. */
    private fun canLaunchFromBackground(): Boolean =
        Build.VERSION.SDK_INT < 35 || Settings.canDrawOverlays(this)

    private fun presentAlarmSurface(spec: AlarmSpec, force: Boolean = false, keepPage: Boolean = false) {
        if (CallAudioMonitor.isBusy(this)) return
        if (!force) {
            val power = getSystemService(Context.POWER_SERVICE) as android.os.PowerManager
            val keyguard = getSystemService(Context.KEYGUARD_SERVICE) as android.app.KeyguardManager
            if (!power.isInteractive || keyguard.isKeyguardLocked) return
        }
        if (!canLaunchAlarmActivity()) {
            android.util.Log.w(
                "PersistAlarm",
                "Cannot show the full-screen alarm surface: 'display over other apps' is not granted, " +
                    "so Android 15 blocks the activity launch. The alarm rings as a heads-up instead."
            )
            return
        }
        try {
            startActivity(
                Intent(this, AlarmActivity::class.java)
                    .putExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID, spec.occurrenceId)
                    .putExtra("title", spec.title)
                    .putExtra("body", spec.body)
                    .putExtra("bodyTemplate", spec.bodyTemplate)
                    .putExtra("baseBody", spec.baseBody)
                    .putExtra("canSilence", spec.canSilence)
                    .putExtra(AlarmActivity.EXTRA_KEEP_PAGE, keepPage)
                    // NEW_TASK without CLEAR_TASK: AlarmActivity is singleInstance, so
                    // this reaches a surface that is already up via onNewIntent instead
                    // of tearing its task down and rebuilding it. That is what lets a
                    // second alarm join the queue on screen rather than replace the one
                    // the user is in the middle of dealing with.
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            )
        } catch (error: Exception) {
            // The launch can still be denied (OEM policies, an OS version we didn't
            // anticipate). We suppressed the heads-up on the assumption it would
            // succeed, so put the loud notification back; otherwise a ringing alarm
            // would have neither a surface nor a banner, which is the one outcome
            // this service must never produce.
            android.util.Log.w("PersistAlarm", "alarm surface launch failed, restoring heads-up: $error")
            repostOnChannel(spec.occurrenceId, spec, CHANNEL_ALARM)
        }
    }

    /**
     * Toggle the "tap again to confirm" prompt for one occurrence and re-post its
     * notification in place. Does not touch the sound/vibration, so the alarm keeps
     * nagging while the user is asked to confirm.
     */
    private fun setConfirming(occurrenceId: String, confirm: Boolean) {
        val spec = active[occurrenceId] ?: adoptPosted(occurrenceId) ?: return
        if (confirm) confirming.add(occurrenceId) else confirming.remove(occurrenceId)
        val notif = buildNotification(spec)
        if (foregroundId == occurrenceId) startForegroundOrPost(notifId(occurrenceId), notif)
        else nm.notify(notifId(occurrenceId), notif)
    }

    /**
     * Snooze, in guaranteed order: capture the spec, tear the current alert down
     * (clear() cancels alarms and wipes the store for this occurrence), THEN store +
     * arm the re-fire. Running inside the service's single-threaded command handler
     * makes the ordering deterministic: the re-fire can't be destroyed by a
     * trailing async stop. The re-fire keeps the spec's fidelity (chosen tone,
     * alarm-or-soft) so a snoozed alarm rings again as an alarm; the store entry
     * also keeps handledLocally() true, so a racing server fire/escalate push for
     * this occurrence stays suppressed instead of double-alerting.
     */
    private fun snoozeLocal(occurrenceId: String, minutes: Int) {
        // Prefer the live spec over the stored one: a locally-escalated ring holds
        // alarm=true in `active` while the store still has the soft pre-escalation
        // spec, and a snoozed alarm must ring again as an alarm when it returns.
        val spec = active[occurrenceId] ?: AlarmStore.find(this, occurrenceId)
        android.util.Log.i(
            "PersistAlarm",
            "snoozeLocal occ=$occurrenceId minutes=$minutes specFound=${spec != null}"
        )
        clear(occurrenceId)
        if (spec != null) {
            val snoozed = spec.copy(fireAtMs = System.currentTimeMillis() + minutes * 60_000L)
            AlarmStore.put(this, snoozed)
            AlarmPlugin.armAlarm(this, snoozed)
        }
    }

    /**
     * Silence an escalation: stop the alarm sound but keep the occurrence nagging.
     * Downgrades the spec to a non-alarm notification in place (no more full-screen
     * / looping sound), restarts its soft re-notify loop if one is configured, and
     * stops the continuous alarm sound unless another occurrence is still ringing.
     * The reminder stays FIRED; only Done/Snooze clear it.
     */
    private fun silenceOccurrence(occurrenceId: String) {
        val spec = active[occurrenceId] ?: return
        if (!spec.alarm) return
        // Read before the queue forgets it: a waiting alarm sits on the quiet call
        // channel, which only alarms use, so the soft nag it becomes has to move.
        val onCallChannel = isCallDeferred(spec)
        // What it drops back to is a soft nag, so it should re-sound in the reminder's
        // soft tone rather than keep ringing the alarm one on every repeat. The armed
        // base spec still holds it: an escalation is a separate `::esc` alarm that
        // upgrades the base occurrence *in place*, so the base entry in AlarmStore is
        // this firing in its pre-escalation form. Read from there rather than from the
        // push, because the shade action and the car reply silence with no push at all.
        val soft = AlarmStore.find(this, occurrenceId)
        val downgraded = spec.copy(
            alarm = false,
            canSilence = false,
            soundUri = soft?.soundUri ?: spec.soundUri,
            soundTitle = soft?.soundTitle ?: spec.soundTitle,
            nagSoundUri = soft?.nagSoundUri ?: spec.nagSoundUri,
            nagSoundTitle = soft?.nagSoundTitle ?: spec.nagSoundTitle
        )
        // An escalation is past the nagging step, so a firing silenced back to a soft
        // notification is nagging even when it escalated before its first follow-up.
        if (downgraded.soundIntervalSeconds > 0) AlarmStore.markNagging(this, occurrenceId)
        deferredAlarms.remove(occurrenceId)
        DeferredAlarmStore.remove(this, occurrenceId)
        active[occurrenceId] = downgraded
        alarmIds.remove(occurrenceId)
        silenceableIds.remove(occurrenceId)
        ringingSpecs.remove(occurrenceId)
        if (onCallChannel || groupFor(downgraded) != groupFor(spec)) {
            // Back to a soft nag, an unscheduled reminder rejoins its stack, and one
            // de-escalated during a call leaves the call channel. Moving it is a quiet
            // cancel + re-post (see startAlarm), and nothing new happened to it, so it
            // must not pop a banner.
            quietPosted.add(occurrenceId)
            repostOnChannel(occurrenceId, downgraded, null)
        } else {
            val notif = buildNotification(downgraded)
            if (foregroundId == occurrenceId) startForegroundOrPost(notifId(occurrenceId), notif)
            else nm.notify(notifId(occurrenceId), notif)
        }
        nagLoops.update(occurrenceId, downgraded.soundIntervalSeconds)
        // Hand the ring to the newest alarm still going, exactly as `clear` does. This
        // was missed when that one was fixed, and the hole is the same shape: silencing
        // the alarm whose tone is playing left every survivor ringing the *silenced*
        // reminder's tone for good, because `continuousAlarm` was still true and
        // nothing re-picked. `soundingTone` stayed stale with it, so a later alarm on
        // that tone would ride the wrong loop rather than start its own.
        val nextAlarm = nextRingingAlarm()
        if (nextAlarm != null) ringTone(nextAlarm) else if (continuousAlarm) stopSound()
        // The alarm is no longer ringing for this occurrence; tear down its
        // full-screen surface so only the (downgraded) shade nag remains.
        dismissAlarmSurface(occurrenceId)
        // A downgraded alarm may now sit on a (minimized) channel, changing the group.
        updateGroupSummary()
        CarListRefresh.notifyChanged(this)
    }

    /**
     * Tell any live full-screen [AlarmActivity] to finish. Pass an occurrence id to
     * dismiss only that one (it ignores the broadcast if it's showing a different
     * occurrence); pass null to dismiss whatever surface is up. The surface otherwise
     * only closes via its own Done/Snooze/Silence buttons, so this covers silence/ack/
     * snooze driven from the shade action or another device.
     */
    private fun dismissAlarmSurface(occurrenceId: String?) {
        val intent = Intent(AlarmActivity.ACTION_DISMISS).setPackage(packageName)
        if (occurrenceId != null) intent.putExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID, occurrenceId)
        sendBroadcast(intent)
    }

    /** (Re)bind the foreground notification to a specific occurrence. */
    private fun bindForeground(spec: AlarmSpec) {
        foregroundId = spec.occurrenceId
        startForegroundOrPost(notifId(spec.occurrenceId), buildNotification(spec))
    }

    /** Re-post every active notification (one bound to the foreground service). */
    private fun repostActive() {
        var bound = false
        for ((id, spec) in active) {
            val notif = buildNotification(spec)
            if (!bound) {
                foregroundId = id
                startForegroundOrPost(notifId(id), notif)
                bound = true
            } else {
                nm.notify(notifId(id), notif)
            }
        }
        updateGroupSummary()
    }

    /**
     * Re-post every active notification so each lands on its (possibly new) channel
     * after a prominence change. A notification's channel can't change on an
     * in-place notify(), so each is cancelled then re-posted; the foreground-bound
     * one is detached first so the service stays alive across the swap. `postedAt`
     * is retained, so positions are preserved and no sound plays (audio is separate).
     *
     * The re-posts are quiet: after the cancel Android sees a new notification, so
     * only an explicit silent post keeps it from popping a banner. Alarms are never
     * posted silently (see [buildNotification]).
     */
    private fun restyleActive() {
        ensureChannels()
        var bound = false
        for ((id, spec) in active) {
            quietPosted.add(id)
            val notif = buildNotification(spec)
            if (!bound) {
                stopForeground(STOP_FOREGROUND_DETACH)
                nm.cancel(notifId(id))
                foregroundId = id
                startForegroundOrPost(notifId(id), notif)
                bound = true
            } else {
                nm.cancel(notifId(id))
                nm.notify(notifId(id), notif)
            }
        }
        if (active.isNotEmpty()) scheduleShadeCheck()
        updateGroupSummary()
    }

    /**
     * After a resync, bring live notifications in line with the server: pick up an
     * edited reminder's title/body (e.g. a rename) and any per-reminder shade-
     * prominence change. Title/body update in place (same channel); a prominence
     * change that moves the channel, or a schedule change that moves the stack, needs
     * a cancel + re-post (an in-place notify() won't move a notification's channel). Prominence applies to soft notifications
     * only (alarms/escalations stay pinned to the alarm channel) but text updates
     * for everything. `postedAt` is retained so no sound replays (audio is separate);
     * a stacked firing whose reminder was edited may move within its stack
     * ([ShadeOrder]), re-posted quietly. Notification tones and nag intervals update too; local
     * alarm/silence state is retained.
     */
    private fun refreshActive() {
        ensureChannels()
        for (id in active.keys.toList()) {
            val current = active[id] ?: continue
            val stored = AlarmStore.find(this, id) ?: continue
            val updated = current.refreshNotificationFrom(stored)
            // A move between stacks (the reminder gained or lost its schedule) takes the
            // same cancel + re-post as a channel move, rather than relying on an
            // in-place update to carry it out of its old group.
            val channelChanged = channelFor(updated) != channelFor(current) ||
                groupFor(updated) != groupFor(current)
            active[id] = updated
            // Interval-only edits still replace the timer, without sounding on save.
            nagLoops.update(id, if (updated.alarm) 0 else updated.soundIntervalSeconds)
            // A nagging firing names its interval ("Nagging every 5 min"), so an interval
            // edit redraws it in place rather than waiting for the next follow-up.
            // Removing the interval ends nagging, which takes the icon and label away too;
            // a firing whose stack does not change would otherwise keep them.
            val labelChanged = isNagging(updated) != isNagging(current) ||
                (isNagging(updated) && updated.soundIntervalSeconds != current.soundIntervalSeconds)
            // Ending it is final: interval added back later starts the firing as a normal
            // reminder again, until it misses a follow-up.
            if (updated.soundIntervalSeconds == 0) AlarmStore.forgetNagging(this, id)
            // An edit can move a stacked firing within its stack (ShadeOrder) without
            // changing anything the row shows. Only a stacked row whose key really moved
            // is re-posted: Android ignores the key on a row of its own, and a ringing
            // alarm (never stacked) must not be re-posted for an edit nobody can see.
            // A firing stored before edit times existed (0) only learns its edit time
            // here: skipping that first fill keeps the first sync after the update from
            // re-posting every stacked row at once, a burst Android sheds updates from.
            val orderChanged = current.editedAtMs != 0L && groupFor(updated) != null &&
                sortKeyFor(updated) != sortKeyFor(current)
            if (updated.title == current.title && updated.body == current.body && !channelChanged && !labelChanged && !orderChanged) continue
            if (id in deferredAlarms) deferredAlarms.defer(updated)
            // A channel move cancels first, so that post is new to Android and must be
            // explicitly quiet; an in-place text update is already covered by alertOnce.
            if (channelChanged) quietPosted.add(id)
            val notif = buildNotification(updated)
            if (channelChanged) {
                // The channel moved: cancel then re-post (detach the foreground-bound
                // one first so the service stays alive across the swap).
                if (foregroundId == id) {
                    stopForeground(STOP_FOREGROUND_DETACH)
                    nm.cancel(notifId(id))
                    startForegroundOrPost(notifId(id), notif)
                } else {
                    nm.cancel(notifId(id))
                    nm.notify(notifId(id), notif)
                }
                scheduleShadeCheck()
            } else if (foregroundId == id) {
                startForegroundOrPost(notifId(id), notif)
            } else {
                nm.notify(notifId(id), notif)
            }
        }
        updateGroupSummary()
        // A resync can have renamed a live reminder or re-cut its checklist body; the
        // car list renders the same text, so it has to redraw too.
        persistDeferredAlarms()
        CarListRefresh.notifyChanged(this)
    }

    /**
     * Whether the post being built should carry its Android Auto mirror.
     *
     * Projecting is not on its own a reason to put a nag in front of a driver.
     * Connecting to Android Auto used to put EVERY live nag into the car form at once,
     * and each one then reached the car as a brand-new arrival, so starting the car
     * replayed the whole backlog as a burst of heads-up cards. A nag is mirrored
     * only if it actually alerted (first fire, or a follow-up nag) since projection
     * began: the car shows reminders as they happen, and the standing backlog lives
     * where it can be read at leisure instead; the car app's own list
     * (`ReminderCarAppService`, direct flavor).
     *
     * Three things ride along with "since":
     * - **A ringing alarm always mirrors.** It is sounding on the phone right now, so it
     *   is happening by any reading, and it's the one thing a driver must not miss.
     * - **Opening the app on the head unit mirrors everything** (`carRequested`, set by
     *   [mirrorBacklogToCar]). Connecting isn't a request for the backlog; opening the app
     *   is, so that is where the backlog is allowed in; see that method.
     * - **[CONNECT_GRACE_MS] before the connect instant counts as after it.**
     *   `CarConnection` is observed asynchronously, so a fire that starts the process
     *   while the phone is *already* projecting can land a second or two before
     *   `projecting` flips true. Without the grace window that fire would be misread as
     *   backlog and never reach the car at all.
     *
     * Because the answer is derived from timestamps rather than stored, the incidental
     * re-posts (keep-alive, swipe-reshow, text/style refresh) can't change it:
     * a mirrored nag stays mirrored and an un-mirrored one stays quiet.
     */
    private fun mirrorsToCar(spec: AlarmSpec): Boolean {
        if (!CarProjection.projecting) return false
        if (spec.alarm) return true
        // The driver opened the app on the head unit and asked for the list; once shown
        // there, a nag stays mirrored for the rest of *this* drive rather than flickering
        // back to its phone form on the next incidental re-post.
        if (carRequestedSince == CarProjection.projectingSince && carRequested.contains(spec.occurrenceId)) return true
        val alerted = alertedAt[spec.occurrenceId] ?: return false
        return alerted >= CarProjection.projectingSince - CONNECT_GRACE_MS
    }

    /**
     * Android Auto just connected: re-post only the nags that qualify for the car right
     * now (see [mirrorsToCar]), in practice a ringing alarm, or one that fired in the
     * moment the connection was coming up. Every other live notification already carries
     * the correct, un-mirrored form, so it is left untouched and never reaches the car
     * as a fresh arrival.
     *
     * In place rather than cancel + re-post: the car form doesn't move a notification
     * between channels, so there is nothing a swap would fix, and an in-place update
     * keeps the phone shade's ordering.
     */
    private fun mirrorEligibleToCar() {
        for ((id, spec) in active) {
            if (!mirrorsToCar(spec)) continue
            android.util.Log.i("PersistAlarm", "car mirror occ=$id alarm=${spec.alarm}")
            val notif = buildNotification(spec)
            if (foregroundId == id) startForegroundOrPost(notifId(id), notif) else nm.notify(notifId(id), notif)
        }
    }

    /**
     * Which channel a notification posts to (visual prominence only):
     * alarms/escalations stay on the prominent alarm channel; otherwise the
     * reminder's own setting, or the device default when it's INHERIT.
     */
    private fun channelFor(spec: AlarmSpec): String {
        if (spec.alarm) return CHANNEL_ALARM
        val minimized = when (spec.shadeProminence) {
            "MINIMIZED" -> true
            "NORMAL" -> false
            else -> AlarmStore.defaultMinimized(this)
        }
        return if (minimized) CHANNEL_MINIMIZED else CHANNEL_NORMAL
    }

    /**
     * The tone to actually play. A reminder's own tone may have been picked on another
     * device, so this is a resolution rather than a parse; see SoundResolver, which
     * owns the fallback chain and the rule that it must never end in silence.
     */
    private fun resolveUri(uriStr: String, title: String, kind: String, defaultType: Int): android.net.Uri =
        SoundResolver.resolve(this, uriStr, title, kind, defaultType)

    /**
     * Keep both group summaries in step with the live notifications: one for the
     * prominent reminders and one for the minimized reminders. A summary is what
     * collapses its group into one shade stack (and, for the prominent group, one
     * status-bar icon). Both summaries are silent (GROUP_ALERT_CHILDREN), so
     * re-posting them on every change never pops a banner.
     */
    private fun updateGroupSummary() {
        updateSummary(
            id = UNSCHEDULED_SUMMARY_ID,
            group = GROUP_KEY_UNSCHEDULED,
            channel = CHANNEL_NORMAL,
            count = active.values.count { groupFor(it) == GROUP_KEY_UNSCHEDULED },
            title = "Unscheduled",
            text = "{{count}} active reminders",
        )
        updateSummary(
            id = MINIMIZED_SUMMARY_ID,
            group = GROUP_KEY_MINIMIZED,
            channel = CHANNEL_MINIMIZED,
            count = minimizedNags().size,
            title = "Reminders",
            text = "{{count}} minimized reminders",
        )
    }

    /**
     * Post or cancel one group's summary. [count] is how many live notifications
     * are posted in [group]; [title] is a catalog key and [text] is one taking a
     * `count` parameter.
     * The channel decides which shade section the collapsed stack sits in.
     *
     * Android only needs a summary once two or more notifications share the group,
     * so a new one is posted from two. It is cancelled only once the group is EMPTY:
     * when an app cancels a summary, Android also cancels every child that is not
     * the foreground-service notification (NotificationManagerService,
     * CancelNotificationRunnable), so cancelling at one would take the surviving
     * reminder down with it. A summary left with one child is hidden by the shade,
     * which shows the child on its own.
     */
    private fun updateSummary(id: Int, group: String, channel: String, count: Int, title: String, text: String) {
        if (count == 0) {
            if (summaryShown[id] == SUMMARY_CANCELLED) return
            summaryShown[id] = SUMMARY_CANCELLED
            nm.cancel(id)
            return
        }
        if (count < 2) return
        val titleText = NativeText.text(this, title)
        val bodyText = NativeText.text(this, text, mapOf("count" to count))
        val accent = AlarmAppearance.palette(this).accent
        // Skip a post that would change nothing. Asked of the shade as well as of our
        // record, so a summary that went missing is still put back.
        val shown = "$channel|$titleText|$bodyText|$accent"
        if (summaryShown[id] == shown && postedText(id) != null) return
        summaryShown[id] = shown
        ensureChannels()
        val summary = NotificationCompat.Builder(this, channel)
            .setContentTitle(titleText)
            .setContentText(bodyText)
            .setSmallIcon(R.drawable.ic_stat)
            .setColor(accent)
            .setGroup(group)
            .setGroupSummary(true)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .build()
        nm.notify(id, summary)
        // In a burst Android may shed this update and leave an old count showing.
        handler.removeCallbacks(summaryCheck)
        handler.postDelayed(summaryCheck, SUMMARY_CHECK_DELAY_MS)
    }

    /**
     * After a burst, compare each posted summary's text with what was last sent and
     * re-post one that Android shed, so the stack never keeps a stale count.
     */
    private fun checkSummaries() {
        val stale = summaryShown.filter { (id, shown) ->
            if (shown == SUMMARY_CANCELLED) return@filter false
            val posted = postedText(id) ?: return@filter false
            !shown.contains("|$posted|")
        }
        if (stale.isEmpty()) return
        for (id in stale.keys) summaryShown.remove(id)
        updateGroupSummary()
    }

    /**
     * Cancel a group's summary unless the shade still shows rows in its group, other
     * than [cancelling]: rows just cancelled can still be listed for a moment, since a
     * cancel is applied asynchronously.
     */
    private fun cancelSummaryIfChildless(summaryId: Int, group: String, cancelling: Set<Int>) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val hasChildren = nm.activeNotifications.any {
                it.id != summaryId && it.id !in cancelling && it.notification.group == group
            }
            if (hasChildren) {
                summaryShown.remove(summaryId)
                return
            }
        }
        summaryShown[summaryId] = SUMMARY_CANCELLED
        nm.cancel(summaryId)
    }

    /** The text of notification [id] as the shade has it, or null when it is not posted. */
    private fun postedText(id: Int): String? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return null
        return nm.activeNotifications.firstOrNull { it.id == id }
            ?.notification?.extras?.getCharSequence(android.app.Notification.EXTRA_TEXT)?.toString()
    }

    /** The live soft nags currently posted in the minimized group. */
    private fun minimizedNags(): Map<String, AlarmSpec> =
        active.filterValues { groupFor(it) == GROUP_KEY_MINIMIZED }

    /**
     * Note that [spec] just genuinely alerted during a call, so its posts stay silent
     * until the call ends and the call's end can give it the banner it missed. Call it
     * before building the notification, which reads the mark. Alarms are not tracked
     * here: the deferred-alarm queue resumes them.
     */
    private fun holdIfCallBusy(spec: AlarmSpec) {
        if (!spec.alarm && CallAudioMonitor.isBusy(this)) heldByCall.add(spec.occurrenceId)
    }

    /**
     * Whether this occurrence's notification is in the shade right now, as the OS
     * reports it. Before Android 6 the OS cannot be asked, so it answers true, which
     * keeps a post off the quiet path (the old, possibly noisy behaviour).
     */
    private fun isPosted(occurrenceId: String): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true
        val id = notifId(occurrenceId)
        return nm.activeNotifications.any { it.id == id }
    }

    /**
     * The channel this occurrence's notification is posted on, as the OS reports it.
     * Null when it is not posted, or before Android 8, which has no channels.
     */
    private fun postedChannel(occurrenceId: String): String? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return null
        val id = notifId(occurrenceId)
        return nm.activeNotifications.firstOrNull { it.id == id }?.notification?.channelId
    }

    /**
     * What [ensureNags] reads back from the shade for one posted notification.
     * [groupKnown] is false where the OS cannot be asked (before Android 6), so
     * [group] says nothing there.
     */
    private data class PostedNag(
        val title: String,
        val body: String,
        val channelId: String?,
        val group: String? = null,
        val groupKnown: Boolean = false
    )

    /**
     * Remove an occurrence's notification so the next post is a new one (the only way
     * to change its channel), detaching the foreground service first if it is bound
     * to it so the service survives the swap.
     */
    private fun cancelForRepost(occurrenceId: String) {
        if (foregroundId == occurrenceId) {
            stopForeground(STOP_FOREGROUND_DETACH)
            foregroundId = null
        }
        nm.cancel(notifId(occurrenceId))
        scheduleShadeCheck()
    }

    /**
     * Run the keep-alive pass ([ensureNags]) shortly after rows were cancelled and
     * re-posted. Android drops an app's notification updates beyond about five a
     * second, and the cancel lands anyway, so a re-post shed in a burst (a call
     * starting or ending, a prominence change, a stack move) left the row gone until
     * the next keep-alive (GitHub issue #36). The pass re-posts what is missing,
     * quietly, judged against what the shade really shows. Not scheduled from inside
     * that pass, so it cannot keep re-arming itself.
     */
    private fun scheduleShadeCheck() {
        if (checkingShade) return
        handler.removeCallbacks(shadeCheck)
        handler.postDelayed(shadeCheck, SHADE_CHECK_DELAY_MS)
    }

    /**
     * Whether this firing is an alarm waiting out a call on the quiet call channel.
     * Only alarms are moved there; a soft nag keeps its own channel during a call.
     */
    private fun isCallDeferred(spec: AlarmSpec): Boolean =
        spec.alarm && (CallAudioMonitor.isBusy(this) || spec.occurrenceId in deferredAlarms)

    /**
     * Whether this post of a soft nag is an alert a call is holding back: posted
     * silently on its own channel now, and re-posted with its banner when the call
     * ends ([giveHeldBanners]).
     */
    private fun isHeldByCall(spec: AlarmSpec): Boolean =
        !spec.alarm && spec.occurrenceId in heldByCall && CallAudioMonitor.isBusy(this)

    /** Where a firing sits within its stack; see [ShadeOrder]. Reads the pinned post time. */
    private fun sortKeyFor(spec: AlarmSpec): String = ShadeOrder.sortKey(
        postedAt[spec.occurrenceId] ?: System.currentTimeMillis(),
        spec.editedAtMs,
        spec.unscheduled
    )

    /**
     * The notification group a firing is posted in, or null for none. The single
     * source for both [buildNotification] and the summary counts: a summary whose
     * count disagreed with its real children would linger as an empty row, or be
     * cancelled under a live child (see [updateSummary]). The rule itself lives in
     * [NotificationStack].
     */
    private fun groupFor(spec: AlarmSpec): String? = NotificationStack.groupFor(
        alarm = spec.alarm,
        minimized = channelFor(spec) == CHANNEL_MINIMIZED,
        nagging = isNagging(spec),
        unscheduled = spec.unscheduled
    )

    /**
     * Whether a soft firing is in its nagging escalation: its first timed follow-up went
     * off unconfirmed ([reNotify] records it), and it still has an interval to nag on.
     * The record lasts until Done or a snooze ([clear]); removing the interval ends the
     * state with it, since a firing that no longer nags has nothing to stand apart for.
     * An alarm is past this step and reads false, so it keeps the alarm's own look.
     */
    private fun isNagging(spec: AlarmSpec): Boolean =
        !spec.alarm && spec.soundIntervalSeconds > 0 && AlarmStore.hasStartedNagging(this, spec.occurrenceId)

    /**
     * The group a posted notification reports, with the compat library's own marker
     * folded into "none": `setSilent` puts an otherwise ungrouped notification in a
     * `"silent"` group so SystemUI can suppress its alert, and that is not a stack.
     */
    private fun postedGroup(group: String?): String? = group?.takeUnless { it == COMPAT_SILENT_GROUP }

    /** Cosmetic updates retain notification ids, posted times, and the existing sound loop. */
    private fun refreshAppearanceNotifications() {
        ensureChannels()
        for ((id, spec) in active) {
            nm.notify(notifId(id), buildNotification(spec, appearanceOnly = true))
        }
        updateGroupSummary()
    }

    override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
        super.onConfigurationChanged(newConfig)
        refreshAppearanceNotifications()
    }

    private fun placeholderNotification(): android.app.Notification {
        ensureChannels()
        return NotificationCompat.Builder(this, CHANNEL_ALARM)
            .setContentTitle(NativeText.text(this, "Reminder"))
            .setSmallIcon(R.drawable.ic_stat)
            .setColor(AlarmAppearance.palette(this).accent)
            .build()
    }

    /**
     * Build one nag's notification. [renotify] marks a post that is a genuine
     * follow-up nag rather than an incidental refresh, which is what lets it alert
     * again; see the `setOnlyAlertOnce` note below. A soft nag in [quietPosted] is
     * posted silent (callers add it only when re-posting a notification known to be
     * gone, since a silent update to one on screen can take down its banner).
     * [appearanceOnly] suppresses heads-up and full-screen presentation even for
     * alarms during color changes.
     */
    private fun buildNotification(
        spec: AlarmSpec,
        channelOverride: String? = null,
        renotify: Boolean = false,
        appearanceOnly: Boolean = false
    ): android.app.Notification {
        // The notification never carries audio (we play the chosen sound via
        // MediaPlayer) so every channel is silent; the channel only controls the
        // reminder's visual prominence in the shade (see channelFor).
        // When we're about to raise the full-screen surface ourselves, drop to the
        // no-peek alarm channel: the heads-up banner would land on top of the very
        // surface it's advertising. Both channels are silent (we ring via
        // MediaPlayer), so this changes prominence only: the alarm still sounds and
        // the notification still carries Done/Snooze for after the surface is left.
        val callBusy = isCallDeferred(spec)
        // A soft nag alerting during a call stays on its own channel, posted silently.
        val callHeld = isHeldByCall(spec)
        val channel = if (callBusy) CHANNEL_CALL_DEFERRED else channelOverride
            ?: if (willPresentAlarmSurface(spec)) CHANNEL_ALARM_NO_PEEK else channelFor(spec)
        // Tapping the body opens the app on this reminder. This MUST be a direct
        // getActivity: routing it through AlarmReceiver so the receiver could call
        // startActivity is a "notification trampoline", which Android 12+ (targetSdk
        // >= 31) silently blocks; the receiver ran, so the nav target was stored, but
        // the app never came forward and the deep link only landed on the next manual
        // open. MainActivity stores the extra into PendingNavStore itself.
        val contentPending = PendingIntent.getActivity(
            this,
            ("open:" + spec.occurrenceId).hashCode(),
            Intent(this, MainActivity::class.java)
                .setAction(Intent.ACTION_MAIN)
                .putExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID, spec.occurrenceId)
                .putExtra(AlarmReceiver.EXTRA_REMINDER_ID, spec.reminderId)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val fullScreen = PendingIntent.getActivity(
            this,
            spec.occurrenceId.hashCode(),
            Intent(this, AlarmActivity::class.java)
                .putExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID, spec.occurrenceId)
                .putExtra("title", spec.title)
                .putExtra("body", spec.body)
                .putExtra("bodyTemplate", spec.bodyTemplate)
                .putExtra("baseBody", spec.baseBody)
                .putExtra("canSilence", spec.canSilence)
                // As with the direct launch above: no CLEAR_TASK, so tapping this
                // alarm's notification while the surface is already up pages to it
                // rather than rebuilding the surface around it alone.
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        // First "Done" tap -> ask for confirmation (doesn't ack); see AlarmReceiver.
        val donePending = PendingIntent.getBroadcast(
            this,
            ("done:" + spec.occurrenceId).hashCode(),
            Intent(this, AlarmReceiver::class.java)
                .setAction(AlarmReceiver.ACTION_DONE)
                .putExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID, spec.occurrenceId),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        // The deliberate confirm tap -> ack + stop (no app launch).
        val confirmPending = PendingIntent.getBroadcast(
            this,
            ("confirm:" + spec.occurrenceId).hashCode(),
            Intent(this, AlarmReceiver::class.java)
                .setAction(AlarmReceiver.ACTION_CONFIRM)
                .putExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID, spec.occurrenceId),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        // Back out of the confirm prompt -> restore the normal Done/Snooze actions.
        val cancelDonePending = PendingIntent.getBroadcast(
            this,
            ("canceldone:" + spec.occurrenceId).hashCode(),
            Intent(this, AlarmReceiver::class.java)
                .setAction(AlarmReceiver.ACTION_CANCEL_DONE)
                .putExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID, spec.occurrenceId),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        // Silence: stop this escalation alarm but keep the reminder nagging.
        val silencePending = PendingIntent.getBroadcast(
            this,
            ("silence:" + spec.occurrenceId).hashCode(),
            Intent(this, AlarmReceiver::class.java)
                .setAction(AlarmReceiver.ACTION_SILENCE)
                .putExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID, spec.occurrenceId),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        // Snooze opens a small picker so the user chooses how long.
        val snoozePending = PendingIntent.getActivity(
            this,
            ("snooze:" + spec.occurrenceId).hashCode(),
            Intent(this, SnoozePickerActivity::class.java)
                .putExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID, spec.occurrenceId)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val reshowPending = PendingIntent.getBroadcast(
            this,
            ("reshow:" + spec.occurrenceId).hashCode(),
            Intent(this, AlarmReceiver::class.java)
                .setAction(AlarmReceiver.ACTION_RESHOW)
                .putExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID, spec.occurrenceId),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val awaitingConfirm = confirming.contains(spec.occurrenceId)
        // Post time is pinned across incidental re-posts (keep-alive, re-bind, style
        // refresh) so those don't shuffle the shade, and re-stamped by a real nag in
        // reNotify so the nag rises back to the top. The sort key also weighs the
        // reminder's last edit (see ShadeOrder), which `when` does not show.
        val posted = postedAt[spec.occurrenceId] ?: System.currentTimeMillis()
        val nagging = isNagging(spec)
        val builder = NotificationCompat.Builder(this, channel)
            .setContentTitle(spec.title)
            .setContentText(if (awaitingConfirm) NativeText.text(this, "Tap \"Confirm done\" to mark complete") else NativeText.body(this, spec))
            // A nagging firing wears the nag icon, which also marks it in the status bar.
            .setSmallIcon(if (nagging) R.drawable.ic_stat_nag else R.drawable.ic_stat)
            .setColor(AlarmAppearance.palette(this).accent)
            .setCategory(if (spec.alarm) NotificationCompat.CATEGORY_ALARM else NotificationCompat.CATEGORY_REMINDER)
            .setPriority(
                if (callBusy || callHeld) NotificationCompat.PRIORITY_LOW
                else if (spec.alarm) NotificationCompat.PRIORITY_MAX
                else NotificationCompat.PRIORITY_HIGH
            )
            .setOngoing(spec.ongoing)
            .setAutoCancel(!spec.ongoing)
            .setWhen(posted)
            .setShowWhen(true)
            // A soft nag is re-posted constantly for reasons that are NOT a nag: the
            // keep-alive, the foreground-service re-assertion on every sync, style
            // refreshes. On a NORMAL-prominence (IMPORTANCE_HIGH) channel each such
            // re-post would otherwise pop a fresh heads-up banner, so the notification
            // "keeps popping up" though nothing new happened. alertOnce suppresses the
            // heads-up on those updates.
            //
            // A *real* nag is the exception, and passes renotify: the whole point of
            // the follow-up is to be noticed again, so it peeks like a new
            // notification instead of only re-sounding under a shade the user never
            // opens. The first fire alerts either way (it's a new post), and alarms
            // never suppress: they're meant to be relentless.
            .setOnlyAlertOnce(appearanceOnly || callBusy || callHeld || (!spec.alarm && !renotify))
            // alertOnce only covers an update to a notification that is still posted.
            // Some bookkeeping paths post one that is gone: a cancel + re-post to move
            // channels (prominence change, de-escalating during a call, Android Auto
            // disconnect) and the keep-alive after process death. Android treats each
            // as new and used to pop a banner for a reminder nothing new had happened
            // to, so those callers mark it in [quietPosted]. Silent works through the
            // group alert behaviour (GROUP_ALERT_SUMMARY on this child), which SystemUI
            // reads to suppress the heads-up. Alarms are never silenced: the same suppression also blocks the
            // full-screen intent. A post mirrored to Android Auto keeps its old
            // behaviour, since the car decides what to show from alerting too.
            //
            // A call holds back a soft nag's alert the same way, car or not, as the quiet
            // call channel used to: the nag keeps its place and channel, and the call's
            // end re-posts it with its banner (see [reconcileCallAudio]).
            .setSilent(
                callHeld ||
                    (spec.occurrenceId in quietPosted && !renotify && !spec.alarm && !mirrorsToCar(spec))
            )
            // Show full content on the lock screen so the user can see *which*
            // reminder is firing without unlocking: the alarm must be findable.
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setSortKey(sortKeyFor(spec))
            // For an alarm, tapping the notification body brings up the full-screen
            // control surface (Done/Snooze) rather than opening the app, so once the
            // heads-up banner collapses the controls are still one tap away. Soft
            // reminders keep opening the app to view the reminder.
            .setContentIntent(if (spec.alarm && !callBusy) fullScreen else contentPending)
        if (awaitingConfirm) {
            builder.addAction(0, NativeText.text(this, "Confirm done"), confirmPending)
            builder.addAction(0, NativeText.text(this, "Not yet"), cancelDonePending)
        } else {
            builder.addAction(0, NativeText.text(this, "Done"), donePending)
            builder.addAction(0, NativeText.text(this, "Snooze"), snoozePending)
            // Escalation alarms also offer De-escalate (stop the alarm, keep nagging:
            // the user-facing label for the silence action).
            if (spec.alarm && spec.canSilence) builder.addAction(0, NativeText.text(this, "De-escalate"), silencePending)
        }
        // The full-screen intent is what covers the locked / screen-off case. When we
        // are launching the activity directly it adds nothing and is a second
        // heads-up trigger, so leave it off for that post.
        if (!appearanceOnly && spec.alarm && !callBusy && channel != CHANNEL_ALARM_NO_PEEK) {
            builder.setFullScreenIntent(fullScreen, true)
        }
        if (spec.ongoing) {
            builder.setDeleteIntent(reshowPending)
        }
        // The header line says why a nagging firing looks different ("Nagging every
        // 5 min"); it is otherwise unused, so nothing else is displaced.
        if (nagging) builder.setSubText(NativeText.nagging(this, spec.soundIntervalSeconds))
        // Stack unscheduled and minimized reminders under a group + summary; scheduled
        // firings, nagging firings and alarms stay on their own rows (see groupFor for why).
        // GROUP_ALERT_CHILDREN keeps the (silent) summary from ever stealing a child's
        // heads-up / full-screen alert.
        builder.setGroup(groupFor(spec)).setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
        if (!awaitingConfirm && spec.body.isNotBlank()) {
            // setContentText alone collapses the body to a single ellipsized line even
            // when the user expands the notification, so a multi-line description was
            // unreadable on the phone. BigTextStyle keeps the author's line breaks and
            // shows the whole body when expanded. Unconditional: the car mirror below
            // is an *extension*, not a style, so unlike the MessagingStyle disguise it
            // replaced it no longer costs the phone its BigTextStyle mid-drive.
            builder.setStyle(NotificationCompat.BigTextStyle().bigText(NativeText.body(this, spec)))
        }
        if (mirrorsToCar(spec)) {
            CarNotificationProjection.extend(this, builder, spec, DEFAULT_SNOOZE_MINUTES)
        }
        return builder.build()
    }

    /**
     * The newest alarm that should be heard once another stops: an alarm waiting in
     * [deferredAlarms] (for a call to end, or for a way to be shown) is skipped, so
     * handing the tone on never rings one that is meant to stay silent.
     */
    private fun nextRingingAlarm(): AlarmSpec? =
        active.values.lastOrNull { it.alarm && it.occurrenceId !in deferredAlarms }

    /**
     * Ring this alarm's tone, unless it is already the tone playing.
     *
     * Only one tone can sound at a time, and with several alarms ringing at once the
     * question of *which* stopped being academic when a tone became a per-reminder
     * choice. The rule: the tone follows the **newest** ringing alarm, because that is
     * the event that just happened, the same reason a nag re-stamps its post time to
     * rise back up the shade. On a clear it falls back to the newest of what remains.
     *
     * Compared by tone rather than by occurrence, so two alarms sharing a tone (the
     * common case: neither overrides anything) don't restart the loop and put an
     * audible gap in a ring that is supposed to be relentless.
     */
    private fun ringTone(spec: AlarmSpec) {
        if (CallAudioMonitor.isBusy(this)) {
            reconcileCallAudio()
            return
        }
        val tone = spec.soundUri to spec.soundTitle
        if (continuousAlarm && soundingTone == tone) return
        startContinuousAlarm(spec.soundUri, spec.soundTitle)
        soundingTone = tone
    }

    /** Alarm: ring the chosen alarm tone continuously (looping) + vibrate until cleared. */
    private fun startContinuousAlarm(soundUri: String, soundTitle: String = "") {
        stopSound()
        val chosen = resolveUri(soundUri, soundTitle, "alarm", RingtoneManager.TYPE_ALARM)
        // Try the chosen tone, then the system default. An alarm that rings silently is
        // the persistence guarantee failing with no symptom, so a playback failure has
        // to be retried rather than swallowed: SoundResolver only promises the URI can
        // be opened, and MediaPlayer can still reject what it finds there (an unplayable
        // codec, a zero-length file, a provider that opens and then errors).
        if (!playLooping(chosen)) {
            val fallback = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
            android.util.Log.w("PersistAlarm", "alarm tone $chosen would not play; falling back to the system default")
            if (fallback != chosen && playLooping(fallback)) {
                continuousAlarm = true
            } else {
                // Out of options: say so, because from here the only alert is the
                // vibration below and the full-screen surface.
                android.util.Log.e("PersistAlarm", "no alarm tone would play; ringing on vibration + screen only")
            }
        } else {
            continuousAlarm = true
        }
        val vib = object : Runnable {
            override fun run() {
                vibrate()
                handler.postDelayed(this, 3000L)
            }
        }
        loops[VIBRATE_KEY] = vib
        handler.post(vib)
    }

    /** Start the looping alarm tone. Returns false if it would not play. */
    private fun playLooping(uri: android.net.Uri): Boolean = try {
        player = MediaPlayer().apply {
            setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
            )
            setDataSource(this@AlarmService, uri)
            isLooping = true
            prepare()
            start()
        }
        true
    } catch (e: Exception) {
        android.util.Log.w("PersistAlarm", "looping alarm tone failed to play: $uri", e)
        player?.release()
        player = null
        false
    }

    /** Notification: play the chosen notification tone once (unless an alarm is ringing). */
    private fun playNotificationSound(soundUri: String, soundTitle: String = "", kind: String = "notification") {
        if (CallAudioMonitor.isBusy(this)) return
        if (continuousAlarm) return // don't interrupt a ringing alarm
        val chosen = resolveUri(soundUri, soundTitle, kind, RingtoneManager.TYPE_NOTIFICATION)
        if (!playOnce(chosen)) {
            val fallback = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
            if (fallback != chosen) {
                android.util.Log.w("PersistAlarm", "notification tone $chosen would not play; falling back to the system default")
                playOnce(fallback)
            }
        }
        vibrate()
    }

    /** Play a tone once. Returns false if it would not play. */
    private fun playOnce(uri: android.net.Uri): Boolean = try {
        player?.release()
        player = MediaPlayer().apply {
            setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
            )
            setDataSource(this@AlarmService, uri)
            isLooping = false
            prepare()
            start()
        }
        true
    } catch (e: Exception) {
        android.util.Log.w("PersistAlarm", "notification tone failed to play: $uri", e)
        player?.release()
        player = null
        false
    }

    /**
     * Notification: re-post + re-sound every N seconds so it keeps nagging.
     *
     * A nag is a fresh appearance, not a silent refresh. Re-stamping `postedAt`
     * floats it back to the top of the shade, and `renotify` lets it peek again, so
     * a follow-up behaves like a new notification rather than a sound coming from a
     * row buried under everything that has arrived since. Sound alone is missable;
     * on mute it is nothing at all.
     *
     * This is also the only place the nag tone applies: the first fire already
     * played `soundUri` in startAlarm, and everything from here on is a follow-up. An
     * unset nag tone falls back to the fire tone, so behavior is unchanged until the
     * user actually picks one.
     */
    private fun reNotify(occurrenceId: String) {
        val current = active[occurrenceId] ?: return
        val now = System.currentTimeMillis()
        postedAt[occurrenceId] = now
        // A follow-up is a real alert, so Android Auto may mirror it during projection.
        alertedAt[occurrenceId] = now
        holdIfCallBusy(current)
        quietPosted.remove(occurrenceId)
        // The first follow-up is where the deadline has been missed: the firing starts
        // nagging and steps out of its usual stack (see NotificationStack). The move rides
        // on this post, which alerts anyway, so it costs no extra banner.
        val groupBefore = groupFor(current)
        AlarmStore.markNagging(this, occurrenceId)
        if (groupFor(current) != groupBefore && isPosted(occurrenceId)) {
            // A stack move is a cancel + re-post, as in startAlarm; the foreground-bound
            // notification has to be re-bound or the service would lose it.
            cancelForRepost(occurrenceId)
        }
        val notif = buildNotification(current, renotify = true)
        if (foregroundId == null) {
            foregroundId = occurrenceId
            startForegroundOrPost(notifId(occurrenceId), notif)
        } else {
            nm.notify(notifId(occurrenceId), notif)
        }
        updateGroupSummary()
        if (current.nagSoundUri.isNotEmpty()) {
            playNotificationSound(current.nagSoundUri, current.nagSoundTitle, "nag")
        } else {
            playNotificationSound(current.soundUri, current.soundTitle)
        }
    }

    private fun vibrate() {
        if (CallAudioMonitor.isBusy(this)) return
        val v = vibrator ?: (getSystemService(Context.VIBRATOR_SERVICE) as Vibrator).also { vibrator = it }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            v.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 600, 400, 600), -1))
        } else {
            @Suppress("DEPRECATION") v.vibrate(longArrayOf(0, 600, 400, 600), -1)
        }
    }

    /** Stop the shared player + the vibration loop (not the per-occurrence re-notify loops). */
    private fun stopSound() {
        loops.remove(VIBRATE_KEY)?.let { handler.removeCallbacks(it) }
        vibrator?.cancel()
        player?.release()
        player = null
        continuousAlarm = false
        soundingTone = null
    }

    private fun clear(occurrenceId: String) {
        deferredAlarms.remove(occurrenceId)
        DeferredAlarmStore.remove(this, occurrenceId)
        active.remove(occurrenceId)
        confirming.remove(occurrenceId)
        postedAt.remove(occurrenceId)
        alertedAt.remove(occurrenceId)
        heldByCall.remove(occurrenceId)
        quietPosted.remove(occurrenceId)
        activeIds.remove(occurrenceId)
        alarmIds.remove(occurrenceId)
        silenceableIds.remove(occurrenceId)
        ringingSpecs.remove(occurrenceId)
        nagLoops.remove(occurrenceId)
        nm.cancel(notifId(occurrenceId))
        // Done/Snooze/dismiss for this occurrence; close its full-screen surface too.
        dismissAlarmSurface(occurrenceId)
        AlarmPlugin.cancelAlarm(this, occurrenceId)
        AlarmStore.remove(this, occurrenceId)
        // Reset the sound-debounce so a future fire (or a snooze re-fire, which routes
        // through here via stopFor) sounds again.
        AlarmStore.clearSounded(this, occurrenceId)
        // Its next appearance (a snooze re-fire) is new again and must alert, and it
        // starts as a normal reminder until it misses its next follow-up.
        AlarmStore.forgetShown(this, occurrenceId)
        AlarmStore.forgetNagging(this, occurrenceId)
        // Also drop any pending escalation timer for this occurrence.
        val escId = occurrenceId + AlarmReceiver.ESC_SUFFIX
        AlarmPlugin.cancelAlarm(this, escId)
        AlarmStore.remove(this, escId)

        // A slot opened: the newest held-back nag takes it.
        shadeShown.remove(occurrenceId)
        heldBack.remove(occurrenceId)
        fillFreedSlot()
        updateOverflowSummary()

        if (active.isEmpty()) {
            clearAll()
            return
        }
        updateGroupSummary()
        CarListRefresh.notifyChanged(this)
        // Re-bind the foreground notification if the cleared one was holding it.
        if (foregroundId == occurrenceId) {
            active.values.lastOrNull()?.let { bindForeground(it) }
        }
        // Keep a ringing alarm going if any alarm occurrence remains; otherwise
        // stop the continuous sound (per-occurrence notification loops continue).
        //
        // `lastOrNull`, not `firstOrNull`: the tone follows the NEWEST ringing alarm
        // (see ringTone), so clearing one hands the sound to the newest of what is
        // left rather than the oldest. Before this it handed it to nobody: the
        // `continuousAlarm` flag was still true, so the survivor kept ringing in the
        // cleared alarm's tone, which per-reminder tones turn from invisible into
        // plainly wrong.
        val nextAlarm = nextRingingAlarm()
        if (nextAlarm != null) {
            ringTone(nextAlarm)
        } else if (continuousAlarm) {
            stopSound()
        }
    }

    /**
     * Take every reminder row out of the shade on sign-out, including ones this service
     * never knew: a service started cold to handle [stopAll] has an empty [active] map
     * while rows from the dead process are still showing, so the shade itself is asked
     * for anything on a reminder channel. Share requests have their own channel and stay.
     *
     * Only for [stopAll]. Other paths that end in [clearAll] from a cold start must leave
     * those rows alone, since they are live reminders that [ensureNags] adopts again.
     */
    private fun cancelOrphanedReminderRows() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        for (posted in nm.activeNotifications) {
            if (posted.notification.channelId in REMINDER_CHANNELS) nm.cancel(posted.tag, posted.id)
        }
    }

    private fun clearAll() {
        deferredAlarms.clear()
        DeferredAlarmStore.replace(this, emptyList())
        stopSound()
        for (r in loops.values) handler.removeCallbacks(r)
        loops.clear()
        nagLoops.clear()
        // Take every live row down before forgetting it. Cancelling a stack's summary
        // removes its children, but a row on its own (a scheduled or nagging firing, or a
        // lone minimized one) would otherwise stay in the shade with dead buttons. The row
        // holding the foreground goes with stopForeground below.
        val cancelledRows = active.keys.map { notifId(it) }.toSet()
        for (id in cancelledRows) nm.cancel(id)
        active.clear()
        confirming.clear()
        postedAt.clear()
        alertedAt.clear()
        heldByCall.clear()
        quietPosted.clear()
        activeIds.clear()
        alarmIds.clear()
        silenceableIds.clear()
        ringingSpecs.clear()
        foregroundId = null
        heldBack.clear()
        shadeShown.clear()
        budgetKnown = false
        // A summary that still has rows under it in the shade is left alone: cancelling
        // a summary also cancels its children, so after a restart in which this process
        // tracks none of them, they vanished until the next keep-alive (issue #36).
        // Sign-out cancels the rows first (cancelOrphanedReminderRows), so it still
        // clears everything.
        cancelSummaryIfChildless(UNSCHEDULED_SUMMARY_ID, GROUP_KEY_UNSCHEDULED, cancelledRows)
        cancelSummaryIfChildless(MINIMIZED_SUMMARY_ID, GROUP_KEY_MINIMIZED, cancelledRows)
        handler.removeCallbacks(summaryCheck)
        handler.removeCallbacks(shadeCheck)
        nm.cancel(OVERFLOW_SUMMARY_ID)
        nm.cancel(LEGACY_SUMMARY_ID)
        dismissAlarmSurface(null)
        CarListRefresh.notifyChanged(this)
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun ensureChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = nm
        if (manager.getNotificationChannel(CHANNEL_CALL_DEFERRED) == null) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_CALL_DEFERRED, "Alarms during calls", NotificationManager.IMPORTANCE_LOW).apply {
                    description = "Alarms waiting quietly until a phone or voice/video call ends"
                    setSound(null, null)
                    enableVibration(false)
                }
            )
        }
        // All channels are silent (we play the chosen tone ourselves via MediaPlayer);
        // they differ only in importance, which controls shade prominence:
        //  - ALARM/NORMAL = HIGH (main shade area, may pop up a heads-up banner)
        //  - MINIMIZED    = LOW  (collapsed "silent" section at the bottom, no pop-up)
        // (CHANNEL_ALARM keeps the legacy id so existing installs don't lose its
        // DND-bypass grant; alarms/escalations always use it.)
        if (manager.getNotificationChannel(CHANNEL_ALARM) == null) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_ALARM, "Alarms & escalations", NotificationManager.IMPORTANCE_HIGH).apply {
                    description = "Ringing alarms and escalated reminders"
                    setSound(null, null)
                    enableVibration(false)
                    setBypassDnd(true)
                }
            )
        }
        if (manager.getNotificationChannel(CHANNEL_ALARM_NO_PEEK) == null) {
            manager.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_ALARM_NO_PEEK,
                    "Alarms (surface shown)",
                    NotificationManager.IMPORTANCE_DEFAULT
                ).apply {
                    description = "Ringing alarms while the full-screen alarm is already on screen"
                    setSound(null, null)
                    enableVibration(false)
                    setBypassDnd(true)
                }
            )
        }
        if (manager.getNotificationChannel(CHANNEL_NORMAL) == null) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_NORMAL, NativeText.text(this, "Reminders"), NotificationManager.IMPORTANCE_HIGH).apply {
                    description = "Persistent reminders shown in the main shade"
                    setSound(null, null)
                    enableVibration(false)
                    setBypassDnd(true)
                }
            )
        }
        if (manager.getNotificationChannel(CHANNEL_MINIMIZED) == null) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_MINIMIZED, "Reminders (minimized)", NotificationManager.IMPORTANCE_LOW).apply {
                    description = "Reminders tucked into the collapsed section of the shade"
                    setSound(null, null)
                    enableVibration(false)
                }
            )
        }
        // The hourly "peek" that lifted minimized reminders into the main section was
        // removed once they were grouped, so drop its channel from existing installs
        // rather than leave a dead entry in the app's notification settings.
        if (manager.getNotificationChannel(LEGACY_CHANNEL_PEEK) != null) {
            manager.deleteNotificationChannel(LEGACY_CHANNEL_PEEK)
        }

        // Update labels on the existing channels. Their ids, importance, sounds and user grants stay intact.
        val labels = listOf(
            Triple(CHANNEL_CALL_DEFERRED, "Alarms during calls", "Alarms waiting quietly until a phone or voice/video call ends"),
            Triple(CHANNEL_ALARM, "Alarms & escalations", "Ringing alarms and escalated reminders"),
            Triple(CHANNEL_ALARM_NO_PEEK, "Alarms (surface shown)", "Ringing alarms while the full-screen alarm is already on screen"),
            Triple(CHANNEL_NORMAL, "Reminders", "Persistent reminders shown in the main shade"),
            Triple(CHANNEL_MINIMIZED, "Reminders (minimized)", "Reminders tucked into the collapsed section of the shade")
        )
        for ((id, name, description) in labels) {
            val channel = manager.getNotificationChannel(id) ?: continue
            channel.name = NativeText.text(this, name)
            channel.description = NativeText.text(this, description)
            manager.createNotificationChannel(channel)
        }
    }

    override fun onDestroy() {
        callAudioMonitor?.stop()
        stopSound()
        for (r in loops.values) handler.removeCallbacks(r)
        handler.removeCallbacks(summaryCheck)
        handler.removeCallbacks(shadeCheck)
        loops.clear()
        nagLoops.clear()
        runCatching { unregisterReceiver(screenReceiver) }
        super.onDestroy()
    }

    companion object {
        const val ACTION_START = "ca.persistent.app.SERVICE_START"
        const val ACTION_STOP = "ca.persistent.app.SERVICE_STOP"
        const val ACTION_RESHOW = "ca.persistent.app.SERVICE_RESHOW"
        const val ACTION_PROMPT_CONFIRM = "ca.persistent.app.SERVICE_PROMPT_CONFIRM"
        const val ACTION_CANCEL_CONFIRM = "ca.persistent.app.SERVICE_CANCEL_CONFIRM"
        const val ACTION_SILENCE = "ca.persistent.app.SERVICE_SILENCE"
        const val ACTION_RESTYLE = "ca.persistent.app.SERVICE_RESTYLE"
        private const val ACTION_APPEARANCE = "ca.persistent.app.SERVICE_APPEARANCE"
        const val ACTION_REFRESH = "ca.persistent.app.SERVICE_REFRESH"
        const val ACTION_ENSURE = "ca.persistent.app.SERVICE_ENSURE"
        private const val ACTION_RELEASE_WAITING = "ca.persistent.app.SERVICE_RELEASE_WAITING"
        private const val ACTION_SURFACE_LEFT = "ca.persistent.app.SERVICE_SURFACE_LEFT"
        const val ACTION_NAG = "ca.persistent.app.SERVICE_NAG"
        const val ACTION_MIRROR_CAR = "ca.persistent.app.SERVICE_MIRROR_CAR"
        const val ACTION_MIRROR_CAR_ALL = "ca.persistent.app.SERVICE_MIRROR_CAR_ALL"
        const val ACTION_SNOOZE_LOCAL = "ca.persistent.app.SERVICE_SNOOZE_LOCAL"
        const val EXTRA_SNOOZE_MINUTES = "snoozeMinutes"
        const val DEFAULT_SNOOZE_MINUTES = 10
        // Don't re-play the same occurrence's sound within this window: de-dups an
        // on-device alarm and a redundant server push landing near-simultaneously.
        // Longer than the local-alarm-vs-push gap (~1-2 min), shorter than the ~15-min
        // background resync and the 10-min default snooze.
        // Alarms/escalations keep the legacy channel id so existing installs retain
        // its DND-bypass grant; the two non-alarm channels split by prominence.
        private const val CHANNEL_CALL_DEFERRED = "reminders_call_deferred"
        private const val CHANNEL_ALARM = "reminders_silent"
        /**
         * Same as [CHANNEL_ALARM] but IMPORTANCE_DEFAULT, so it never pops a heads-up
         * banner. Used for the one case where the banner would be redundant: we are
         * putting the full-screen alarm up ourselves, and showing both at once is
         * just clutter over the surface the user is already looking at.
         */
        private const val CHANNEL_ALARM_NO_PEEK = "reminders_alarm_no_peek"
        private const val CHANNEL_NORMAL = "reminders_normal"
        private const val CHANNEL_MINIMIZED = "reminders_minimized"
        /** Every channel a reminder row or stack summary is posted on (see [cancelOrphanedReminderRows]). */
        private val REMINDER_CHANNELS = setOf(
            CHANNEL_CALL_DEFERRED, CHANNEL_ALARM, CHANNEL_ALARM_NO_PEEK, CHANNEL_NORMAL, CHANNEL_MINIMIZED
        )
        // Retired channel, kept only so ensureChannels can delete it from existing installs.
        private const val LEGACY_CHANNEL_PEEK = "reminders_peek"
        // How far before the Android Auto connect instant a genuine alert still counts as
        // having happened "since" it: CarConnection is observed asynchronously, so a fire
        // that starts the process while already projecting can beat the flag by a moment.
        private const val CONNECT_GRACE_MS = 60_000L
        private const val SENTINEL_ID = 4201
        // Older versions stacked every prominent reminder in this group and summary. A
        // notification can outlive the process that posted it (an app update), so
        // ensureNags moves any left in it and then retires the old summary.
        private const val LEGACY_GROUP_KEY = "ca.persistent.app.reminders"
        private const val LEGACY_SUMMARY_ID = 4202
        // Group key + summary id that stack the unscheduled reminders (see groupFor).
        private const val GROUP_KEY_UNSCHEDULED = NotificationStack.UNSCHEDULED
        private const val UNSCHEDULED_SUMMARY_ID = 4204
        // androidx NotificationCompat.Builder.setSilent's group for an otherwise
        // ungrouped notification (NotificationCompat.GROUP_KEY_SILENT).
        private const val COMPAT_SILENT_GROUP = "silent"
        // The same for the minimized reminders, which collapse into one stack in the
        // silent section of the shade.
        private const val GROUP_KEY_MINIMIZED = NotificationStack.MINIMIZED
        private const val MINIMIZED_SUMMARY_ID = 4203
        // The one summary counting the soft nags [ShadeBudget] holds back.
        private const val OVERFLOW_SUMMARY_ID = 4205
        // Marks a summary this process cancelled (see summaryShown).
        private const val SUMMARY_CANCELLED = "cancelled"
        // Long enough for a burst of posts to settle before checking what stuck.
        private const val SUMMARY_CHECK_DELAY_MS = 2_000L
        // Long enough for Android's update-rate estimate to settle after a burst.
        private const val SHADE_CHECK_DELAY_MS = 2_500L
        private const val VIBRATE_KEY = "__vibrate__"

        // What's currently showing (and which of those are ringing as an alarm), so
        // a resync can re-arm future alarms without re-firing ones already on screen.
        val activeIds: MutableSet<String> = java.util.Collections.synchronizedSet(LinkedHashSet())
        val alarmIds: MutableSet<String> = java.util.Collections.synchronizedSet(LinkedHashSet())

        /**
         * The ringing alarms themselves, not just their ids, in the order they started
         * ringing: what AlarmActivity pages through.
         *
         * `alarmIds` alone can't answer it: the surface has to draw a title, a body and
         * whether De-escalate applies, and it is a separate process-visible object from
         * the service instance, which may not even be alive when the surface is rebuilt.
         * Process-global for the same reason the id sets are.
         *
         * Insertion order is deliberate and is the queue's order: oldest ringing first.
         * That differs from the shade and the in-app lists, where newest sits on top
         * (notification-behavior.md §4a): those are scanned, this is worked through,
         * and a queue that reshuffles under the user's thumb loses their place.
         */
        private val ringingSpecs: MutableMap<String, AlarmSpec> =
            java.util.Collections.synchronizedMap(LinkedHashMap())

        /** Snapshot of the ringing alarms, oldest first. */
        fun ringingAlarms(): List<AlarmSpec> = synchronized(ringingSpecs) { ringingSpecs.values.toList() }

        /**
         * Of the ringing ones, which can be de-escalated back to a soft nag: mirroring
         * the `alarm && canSilence` test the notification's own De-escalate action makes
         * on the live spec, for surfaces that can't reach it.
         *
         * It has to be published from here rather than read back from [AlarmStore],
         * because an escalation upgrades the base occurrence *in place*: the live spec
         * carries `canSilence`, while the store still holds the pre-escalation spec that
         * says it can't.
         */
        val silenceableIds: MutableSet<String> = java.util.Collections.synchronizedSet(LinkedHashSet())
        fun isActive(occurrenceId: String): Boolean = activeIds.contains(occurrenceId)
        fun isAlarmActive(occurrenceId: String): Boolean = alarmIds.contains(occurrenceId)
        fun isSilenceable(occurrenceId: String): Boolean = silenceableIds.contains(occurrenceId)

        /**
         * Clear any live notification whose occurrence isn't in the latest sync set
         * (`keepBaseIds` = the base occurrence ids the server still wants shown). This
         * is how a resync catches up on dismisses it missed while offline: an
         * occurrence acked/superseded/deleted elsewhere is no longer in the set, so its
         * lingering notification is stopped. Active ids are always base ids (an
         * escalation upgrades the base occurrence in place), so they compare directly.
         */
        fun cancelMissing(context: Context, keepBaseIds: Set<String>) {
            val deferred = DeferredAlarmStore.all(context).map { it.occurrenceId }
            for (id in (activeIds.toList() + deferred).distinct()) {
                if (id !in keepBaseIds) stopFor(context, id)
            }
        }

        /**
         * Called by the confirm action: queue the ack and stop the alarm. Deliberately
         * does NOT launch the app: the WebView posts the queued ack when it next runs.
         */
        fun markDone(context: Context, occurrenceId: String) {
            PendingAckStore.add(context, occurrenceId)
            stopFor(context, occurrenceId)
            // Deliver the ack to the server promptly (not on the next 15-min cycle):
            // it stops nagging on other devices, and closes the race where the server
            // escalates-and-pushes an occurrence the user has already confirmed.
            SyncWorker.syncNow(context)
        }

        /**
         * Re-post every live notification. Used when Android Auto projection *stops*, so
         * any nag that gained the car extension loses it. No-op when nothing is showing.
         *
         * Deliberately not the connect path; see [mirrorLiveToCar].
         */
        fun restyleAll(context: Context) {
            if (activeIds.isNotEmpty()) {
                deliver(context, Intent(context, AlarmService::class.java).setAction(ACTION_RESTYLE))
            }
        }

        /** Update only existing notifications when the device's app palette changes. */
        fun refreshAppearance(context: Context) {
            if (activeIds.isNotEmpty()) {
                deliver(context, Intent(context, AlarmService::class.java).setAction(ACTION_APPEARANCE))
            }
        }

        /**
         * Android Auto projection just started. Re-posts only the nags that qualify for
         * the car right now: a ringing alarm, or one that fired as the connection came
         * up (see `mirrorsToCar`). Everything already on screen stays as it is, so
         * starting the car no longer replays the standing backlog into it as a burst of
         * fresh cards; that list is what the car app's own screen is for.
         */
        fun mirrorLiveToCar(context: Context) {
            if (activeIds.isNotEmpty()) {
                deliver(context, Intent(context, AlarmService::class.java).setAction(ACTION_MIRROR_CAR))
            }
        }

        /**
         * The user opened Persistent **on the head unit**: mirror the whole standing
         * backlog into the car, not just what alerted since the connection came up.
         *
         * This is the other half of the connect rule, and it is what makes that rule
         * liveable. Connecting stays quiet because projecting isn't a request; opening the
         * app *is* one, and an explicit one, so everything unconfirmed becomes a car card
         * carrying Done and Snooze. The car app's list screen shows the same set silently
         * at the same moment; this is what puts those two actions one tap away in the
         * notification shade rather than three screens into the app.
         *
         * Called from the car app's session lifecycle (direct flavor). No-op with nothing
         * showing, and self-expiring at the end of the drive (see `carRequestedSince`).
         */
        fun mirrorBacklogToCar(context: Context) {
            if (activeIds.isNotEmpty()) {
                deliver(context, Intent(context, AlarmService::class.java).setAction(ACTION_MIRROR_CAR_ALL))
            }
        }

        /** First Done tap: switch the notification into its confirm state. */
        fun promptConfirm(context: Context, occurrenceId: String) {
            deliver(
                context,
                Intent(context, AlarmService::class.java)
                    .setAction(ACTION_PROMPT_CONFIRM)
                    .putExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID, occurrenceId)
            )
        }

        /** Not yet: restore the notification's normal Done/Snooze actions. */
        fun cancelConfirm(context: Context, occurrenceId: String) {
            deliver(
                context,
                Intent(context, AlarmService::class.java)
                    .setAction(ACTION_CANCEL_CONFIRM)
                    .putExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID, occurrenceId)
            )
        }

        /**
         * User pressed Silence here: queue the silence for the server (drained by the
         * WebView) and downgrade the local alarm to a soft nag. Does NOT ack/snooze.
         */
        fun silence(context: Context, occurrenceId: String) {
            PendingSilenceStore.add(context, occurrenceId)
            silenceLocal(context, occurrenceId)
            SyncWorker.syncNow(context)
        }

        /**
         * Silence driven by the server (another device already silenced it): downgrade
         * the local alarm without re-queuing a pending silence.
         */
        fun silenceLocal(context: Context, occurrenceId: String) {
            deliver(
                context,
                Intent(context, AlarmService::class.java)
                    .setAction(ACTION_SILENCE)
                    .putExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID, occurrenceId)
            )
        }

        /**
         * Snooze for `minutes`: stop the current alarm, re-arm the local re-fire, and
         * queue the snooze for the server (drained on the next sync) so it's
         * authoritative and syncs across devices. The escalation backstop stays
         * server-anchored to the original fire.
         *
         * The stop and the re-arm MUST run in that order inside the service: this
         * used to stopFor() (an async startService) and then store+arm the re-fire
         * directly, and the stop's clear() would land afterwards, cancelling the
         * just-armed re-fire and deleting its store entry. Every native snooze
         * silently lost its local re-fire (only server push could revive it), and the
         * emptied store made handledLocally() wave a duplicate fire/escalate push
         * through as a second, default-tone alarm.
         */
        fun snooze(context: Context, occurrenceId: String, minutes: Int) {
            PendingSnoozeStore.add(context, occurrenceId, minutes)
            deliver(
                context,
                Intent(context, AlarmService::class.java)
                    .setAction(ACTION_SNOOZE_LOCAL)
                    .putExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID, occurrenceId)
                    .putExtra(EXTRA_SNOOZE_MINUTES, minutes)
            )
            SyncWorker.syncNow(context)
        }

        fun stopFor(context: Context, occurrenceId: String) {
            deliver(
                context,
                Intent(context, AlarmService::class.java)
                    .setAction(ACTION_STOP)
                    .putExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID, occurrenceId)
            )
        }

        fun stopAll(context: Context) {
            deliver(context, Intent(context, AlarmService::class.java).setAction(ACTION_STOP))
        }

        /**
         * Apply synced text, tones, nag intervals and prominence to live notifications.
         * No-op when nothing is showing, so it won't spin up the service needlessly.
         */
        fun refreshActiveReminders(context: Context) {
            if (activeIds.isNotEmpty()) {
                deliver(context, Intent(context, AlarmService::class.java).setAction(ACTION_REFRESH))
            }
        }

        /**
         * The app came to the foreground: ring any alarm that waited because nothing could
         * show it, now that its screen can open. Does nothing when no alarm is waiting.
         */
        fun releaseWaitingAlarms(context: Context) {
            if (DeferredAlarmStore.all(context).isEmpty()) return
            deliver(context, Intent(context, AlarmService::class.java).setAction(ACTION_RELEASE_WAITING))
        }

        /**
         * The alarm screen left the foreground with alarms still unanswered. The service
         * holds them silently if nothing else can show them (see holdUnseenAlarms).
         */
        fun surfaceLeft(context: Context) {
            if (ringingAlarms().isEmpty()) return
            deliver(context, Intent(context, AlarmService::class.java).setAction(ACTION_SURFACE_LEFT))
        }

        /**
         * Re-post any overdue soft nag whose notification isn't currently showing,
         * silently (see [ensureNags]): the durable keep-alive that restores a nag the
         * OS removed when it killed the process/foreground service. Reads the persisted
         * [AlarmStore] so it works offline and from a cold start; only starts the
         * service when there's actually something overdue to (re)show, so it never
         * needlessly spins one up.
         *
         * Runs from background syncs (the page's resync while the app is backgrounded,
         * and [SyncWorker]), where Android may refuse to start the service; see
         * [deliver]. A live service already holds the foreground, so it gets a plain
         * start, which Android allows while the app has a foreground service. Only a
         * cold service needs a foreground start, and that is the one Android 12+
         * refuses in the background unless the user allowed unrestricted battery use.
         * A refused pass is skipped: nothing is lost, because the next allowed start
         * (opening the app, an exact alarm, a high-priority push) re-runs it from the
         * persisted store.
         */
        fun ensureNags(context: Context) {
            val now = System.currentTimeMillis()
            val hasDue = AlarmStore.all(context).any {
                !it.alarm && it.fireAtMs <= now && !it.occurrenceId.endsWith(AlarmReceiver.ESC_SUFFIX)
            }
            if (!hasDue && DeferredAlarmStore.all(context).isEmpty()) return
            val intent = Intent(context, AlarmService::class.java).setAction(ACTION_ENSURE)
            deliver(context, intent, foreground = activeIds.isEmpty())
        }

        /**
         * Send [intent] to the service, or log and drop it when Android refuses the start.
         * Returns whether Android accepted it.
         *
         * Android 8+ refuses a plain start while the app is in the background without a
         * foreground service, and Android 12+ refuses a foreground start ([foreground])
         * from the background unless an exemption applies: a visible activity, an exact
         * alarm, a high-priority push, a notification action, or unrestricted battery
         * use. Both refusals are an IllegalStateException, and uncaught it killed the app
         * from a background resync, taking every live notification and any ringing alarm
         * with it. Callers on a user's notification tap or an alarm broadcast are exempt,
         * so in practice only background syncs are refused, and those re-derive their
         * work from persisted state on the next allowed start.
         */
        private fun deliver(context: Context, intent: Intent, foreground: Boolean = false): Boolean {
            try {
                if (foreground && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
                return true
            } catch (error: IllegalStateException) {
                android.util.Log.w("PersistAlarm", "service start refused in the background; skipped ${intent.action}", error)
                return false
            }
        }

        /**
         * Set the device-default shade prominence (for reminders set to INHERIT).
         * Persists immediately; only nudges the running service to re-post live
         * notifications when the value actually changed and something is showing, so
         * it's safe to call on every startup without needless re-posts.
         */
        fun setDefaultProminence(context: Context, minimized: Boolean) {
            val changed = AlarmStore.defaultMinimized(context) != minimized
            AlarmStore.setDefaultMinimized(context, minimized)
            if (changed && activeIds.isNotEmpty()) {
                deliver(
                    context,
                    Intent(context, AlarmService::class.java).setAction(ACTION_RESTYLE)
                )
            }
        }
    }
}
