package ca.persistent.app.alarm

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.SystemClock

/**
 * Receives the AlarmManager fire (and the notification "Done"/"Snooze" actions)
 * and drives [AlarmService] accordingly.
 */
class AlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val occurrenceId = intent.getStringExtra(EXTRA_OCCURRENCE_ID) ?: return
        when (intent.action) {
            ACTION_FIRE -> {
                val spec = AlarmStore.find(context, occurrenceId) ?: return
                // An escalation timer (<id>::esc) upgrades the *base* occurrence to
                // an alarm in place, so it shares the one notification + sound and a
                // single Done clears it. The esc spec already carries alarm=true.
                val isEsc = occurrenceId.endsWith(ESC_SUFFIX)
                val displayId = if (isEsc) occurrenceId.removeSuffix(ESC_SUFFIX) else occurrenceId
                val serviceIntent = Intent(context, AlarmService::class.java).apply {
                    action = AlarmService.ACTION_START
                    putExtra(EXTRA_OCCURRENCE_ID, displayId)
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
                    // Carried so the service's copy of this spec keeps it: a native
                    // snooze writes that copy back to the store, and a dropped value
                    // would quietly turn the confirmation back on until the next sync.
                    putExtra("confirmDone", spec.confirmDone)
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(serviceIntent)
                } else {
                    context.startService(serviceIntent)
                }
                // The escalation timer is one-shot; consume it so a resync can't re-fire it.
                if (isEsc) {
                    AlarmStore.remove(context, occurrenceId)
                    AlarmPlugin.cancelAlarm(context, occurrenceId)
                }
            }
            ACTION_DONE -> {
                // First tap on the notification's "Done": do NOT ack yet. Swap the
                // notification into a confirm state (Confirm done / Not yet) so an
                // accidental pocket tap can't dismiss the nag. The alarm keeps ringing.
                //
                // Unless this person turned the confirmation off for the reminder:
                // then the one tap completes it, held only to the double-tap guard
                // (the row below slides under the same finger once this one clears).
                if (AlarmStore.confirmsDone(context, occurrenceId)) {
                    AlarmService.promptConfirm(context, occurrenceId)
                } else if (SingleTapDoneGuard.accept(SystemClock.elapsedRealtime())) {
                    AlarmService.markDone(context, occurrenceId)
                }
            }
            ACTION_CONFIRM -> {
                // The deliberate second tap (or the full-screen alarm activity's Done):
                // queue the ack and stop the alarm. Intentionally does NOT open the app
                // — the web layer posts the queued ack when it next runs.
                AlarmService.markDone(context, occurrenceId)
            }
            ACTION_CANCEL_DONE -> {
                // Backed out of the confirm prompt: restore the normal Done/Snooze
                // notification. The alarm was never interrupted.
                AlarmService.cancelConfirm(context, occurrenceId)
            }
            ACTION_SNOOZE -> {
                val minutes = intent.getIntExtra(EXTRA_MINUTES, AlarmService.DEFAULT_SNOOZE_MINUTES)
                AlarmService.snooze(context, occurrenceId, minutes)
            }
            ACTION_SILENCE -> {
                // Stop this escalation alarm but keep the reminder nagging. Queues a
                // pending silence for the server and downgrades the local alarm.
                AlarmService.silence(context, occurrenceId)
            }
            ACTION_RESHOW -> {
                val serviceIntent = Intent(context, AlarmService::class.java)
                    .setAction(AlarmService.ACTION_RESHOW)
                    .putExtra(EXTRA_OCCURRENCE_ID, occurrenceId)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(serviceIntent)
                } else {
                    context.startService(serviceIntent)
                }
            }
            NagWakeups.ACTION_NAG -> {
                // A follow-up nag is due (see NagWakeups). An exact alarm may start a
                // foreground service from the background; the inexact fallback (no
                // exact-alarm grant) may not. Then this occurrence's follow-ups stop,
                // though its notification stays up.
                val serviceIntent = Intent(context, AlarmService::class.java)
                    .setAction(AlarmService.ACTION_NAG)
                    .putExtra(EXTRA_OCCURRENCE_ID, occurrenceId)
                    .putExtra(NagWakeups.EXTRA_GENERATION, intent.getLongExtra(NagWakeups.EXTRA_GENERATION, 0))
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        context.startForegroundService(serviceIntent)
                    } else {
                        context.startService(serviceIntent)
                    }
                } catch (error: IllegalStateException) {
                    android.util.Log.w("PersistAlarm", "nag wake-up could not start the service occ=$occurrenceId", error)
                }
            }
        }
    }

    companion object {
        const val ACTION_FIRE = "ca.persistent.app.ALARM_FIRE"
        const val ACTION_DONE = "ca.persistent.app.ALARM_DONE"
        const val ACTION_CONFIRM = "ca.persistent.app.ALARM_CONFIRM"
        const val ACTION_CANCEL_DONE = "ca.persistent.app.ALARM_CANCEL_DONE"
        const val ACTION_SNOOZE = "ca.persistent.app.ALARM_SNOOZE"
        const val ACTION_SILENCE = "ca.persistent.app.ALARM_SILENCE"
        const val ACTION_RESHOW = "ca.persistent.app.ALARM_RESHOW"
        // Android Auto's own Done/Snooze buttons reuse ACTION_CONFIRM and ACTION_SNOOZE
        // above: the car needs no receiver actions of its own (see CarNotificationProjection).
        const val EXTRA_OCCURRENCE_ID = "occurrenceId"
        const val EXTRA_REMINDER_ID = "reminderId"
        const val EXTRA_MINUTES = "minutes"
        /** Suffix marking the escalation timer for an occurrence (see nativeSync.ts). */
        const val ESC_SUFFIX = "::esc"
    }
}
