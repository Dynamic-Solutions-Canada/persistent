package ca.persistent.app.alarm

import android.content.Context
import android.content.Intent
import android.os.Build
import com.capacitorjs.plugins.pushnotifications.MessagingService
import com.google.firebase.messaging.RemoteMessage

/**
 * FCM receiver for server-pushed reminder events — the cross-device / ad-hoc /
 * escalation backup to on-device exact alarms (see docs/alarm-architecture.md).
 *
 * It acts on the self-contained data payload even when the WebView/bridge is dead,
 * so a reminder fired, escalated, silenced, or dismissed on the server still
 * reaches a fully-closed app. It extends Capacitor's MessagingService and calls
 * through to super, so the @capacitor/push-notifications JS events still fire when
 * the bridge is alive (token registration, foreground resync). It is registered in
 * place of Capacitor's own service via the manifest (see setup-android.mjs); both
 * the native action and the JS resync are idempotent, so the overlap is harmless.
 *
 * Handles the server's native-device push contract: dismiss clears the
 * notification; fire/escalate shows it; silence downgrades a ringing escalation;
 * request shows a share or assignment request (RequestNotifier).
 * Fidelity note: the push payload carries no sound/prominence, but the chosen tones
 * are mirrored into native storage (AlarmStore.setSyncConfig) so a pushed ring
 * plays the user's sound; shade prominence falls back to INHERIT (device default).
 * The on-device scheduled alarm stays the full-fidelity primary path. High-priority
 * FCM messages grant the temporary allowance to start the foreground service here.
 */
class FcmService : MessagingService() {

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        handle(applicationContext, message.data)
    }

    private fun handle(context: Context, data: Map<String, String>) {
        val type = data["type"] ?: return
        val occurrenceId = data["occurrenceId"]
        // A registration can outlive the sign-in that made it, so never show a push for an
        // account this install is not signed in to; see PushAccountGate.
        val accepted = PushAccountGate.accepts(
            type,
            pushAccount = data["accountId"],
            storedAccount = AlarmStore.accountId(context),
            signedOut = AlarmStore.signedOut(context),
        )
        if (!accepted) {
            android.util.Log.i("PersistAlarm", "fcm $type ignored: not for this install's account")
            return
        }
        when (type) {
            // Acked / superseded / deleted elsewhere: clear the nag and any escalation
            // alarm. Guarded — stopFor drives the running service; if nothing's showing
            // (and the service isn't up) there's nothing to clear.
            "dismiss" -> if (occurrenceId != null) {
                runCatching { AlarmService.stopFor(context, occurrenceId) }
                runCatching { AlarmService.stopFor(context, occurrenceId + AlarmReceiver.ESC_SUFFIX) }
            }
            // Silenced elsewhere: stop this device's ringing alarm but keep nagging.
            "silence" -> if (occurrenceId != null) runCatching { AlarmService.silenceLocal(context, occurrenceId) }
            // The on-device scheduled alarm is the full-fidelity primary (it rings with
            // the user's CHOSEN tone and, for alarms, the full-screen surface). A fire/
            // escalate push is only a BACKUP for when this device didn't schedule the
            // occurrence locally (web-only, never synced, or a cross-device nudge). If we
            // already have it — armed in AlarmStore or showing — skip the push so it
            // doesn't double-alert with the default tone (this service can't read the
            // WebView's chosen sound, so its fallback is always the system default).
            "fire", "escalate" -> if (occurrenceId != null) {
                val local = handledLocally(context, occurrenceId)
                android.util.Log.i("PersistAlarm", "fcm $type occ=$occurrenceId handledLocally=$local")
                if (!local) startAlarm(context, type, occurrenceId, data)
            }
            // "sync": no self-contained payload (a reminder was created/edited/deleted
            // on the web), but the background worker CAN re-pull via the mirrored cookie
            // without the WebView — kick it off so the change reaches a closed device in
            // seconds instead of waiting for the next ~15-min periodic cycle. super()
            // also forwarded to JS, which resyncs too when the bridge happens to be up.
            "sync" -> runCatching { SyncWorker.syncNow(context) }
            // Someone offered a share or an assignment: an ordinary notification
            // that opens the app, where the request is answered. Never an alarm.
            "request" -> runCatching { RequestNotifier.show(context, data) }
        }
    }

    /**
     * Whether this device already owns the occurrence locally, so a fire/escalate
     * push would be a redundant second alert. True if it's currently showing/ringing,
     * still scheduled in [AlarmStore] (the base alarm or its `::esc` escalation), or
     * the user has ALREADY acted on it here and the action is still queued for the
     * server (pending ack/snooze): a Done tap clears the local state immediately, so
     * a server push dispatched before the queued ack drains would otherwise re-ring
     * a reminder the user just confirmed — with the default tone, since this service
     * can't read the chosen sound. Only when none of these hold is the push the sole
     * surface, so it acts.
     */
    private fun handledLocally(context: Context, occurrenceId: String): Boolean =
        AlarmService.isActive(occurrenceId) ||
            AlarmStore.find(context, occurrenceId) != null ||
            AlarmStore.find(context, occurrenceId + AlarmReceiver.ESC_SUFFIX) != null ||
            PendingAckStore.all(context).contains(occurrenceId) ||
            PendingSnoozeStore.contains(context, occurrenceId)

    private fun startAlarm(context: Context, type: String, occurrenceId: String, data: Map<String, String>) {
        val alarm = data["alarm"] == "true" || type == "escalate"
        val legacyBody = data["body"] ?: ""
        val baseBody = if (type == "escalate") {
            PushBodyRange.extract(legacyBody, data["bodyRange"])
                // Transitional payloads from an older localized server remain readable.
                ?: data["baseBody"]
        } else null
        val spec = AlarmSpec(
            occurrenceId = occurrenceId,
            fireAtMs = System.currentTimeMillis(),
            title = data["title"] ?: NativeText.text(context, "Reminder"),
            // New payloads carry untouched content. Current local language outranks stale registration metadata.
            body = if (baseBody != null) {
                if (baseBody.isEmpty()) NativeText.text(context, "Escalated")
                else NativeText.text(context, "{{body}} (escalated)", mapOf("body" to baseBody))
            } else legacyBody,
            bodyTemplate = if (baseBody != null) "escalated" else "",
            baseBody = baseBody ?: "",
            soundIntervalSeconds = data["soundIntervalSeconds"]?.toIntOrNull() ?: 0,
            alarm = alarm,
            ongoing = true,
            // Two tones can apply here, in this order.
            //
            // The *reminder's* own tone rides the payload, because this path runs
            // exactly when the device has no local alarm for the occurrence (see
            // handledLocally) and so has no other way to know it. It carries its title
            // too: it was picked on whichever device the user set it from, and
            // SoundResolver needs both to find it here.
            //
            // Failing that, the *device's* tone, mirrored into native storage by the
            // WebView on each foreground sync (AlarmStore.setSyncConfig, for the
            // background worker) — so a push-delivered ring (e.g. a just-created
            // reminder firing before this device has synced it) still plays the user's
            // sound instead of the system default. "" (never mirrored) means default.
            soundUri = data["soundUri"]
                ?: AlarmStore.soundUri(context, if (alarm) "alarm" else "notification"),
            soundTitle = data["soundTitle"] ?: "",
            // An alarm loops one continuous tone, so it has no separate follow-up tone
            // — which is also why the server sends no nag tone with an alarm push.
            nagSoundUri = data["nagSoundUri"]
                ?: if (alarm) "" else AlarmStore.soundUri(context, "nag"),
            nagSoundTitle = data["nagSoundTitle"] ?: "",
            reminderId = data["reminderId"] ?: "",
            canSilence = type == "escalate",
            shadeProminence = "INHERIT",
            unscheduled = data["unscheduled"] == "true",
            editedAtMs = data["editedAtMs"]?.toLongOrNull() ?: 0L
        )
        // Persist so a reboot / resync keeps it, then show it now.
        AlarmStore.put(context, spec)
        val intent = Intent(context, AlarmService::class.java).apply {
            action = AlarmService.ACTION_START
            putExtra(AlarmReceiver.EXTRA_OCCURRENCE_ID, occurrenceId)
            putExtra("title", spec.title)
            putExtra("body", spec.body)
            putExtra("bodyTemplate", spec.bodyTemplate)
            putExtra("baseBody", spec.baseBody)
            putExtra("soundIntervalSeconds", spec.soundIntervalSeconds)
            putExtra("alarm", spec.alarm)
            putExtra("ongoing", spec.ongoing)
            putExtra("soundUri", spec.soundUri)
            putExtra("soundTitle", spec.soundTitle)
            putExtra("nagSoundUri", spec.nagSoundUri)
            putExtra("nagSoundTitle", spec.nagSoundTitle)
            putExtra("reminderId", spec.reminderId)
            putExtra("canSilence", spec.canSilence)
            putExtra("shadeProminence", spec.shadeProminence)
            putExtra("unscheduled", spec.unscheduled)
            putExtra("editedAtMs", spec.editedAtMs)
            // Always true here: a push does not carry the setting, so a firing
            // learned from one confirms until a sync says otherwise.
            putExtra("confirmDone", spec.confirmDone)
        }
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent)
            else context.startService(intent)
        }
    }
}
