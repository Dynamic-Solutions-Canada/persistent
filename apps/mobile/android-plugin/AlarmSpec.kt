package ca.persistent.app.alarm

import org.json.JSONObject

/** One scheduled alarm, mirrored from the JS ScheduledAlarm shape. */
data class AlarmSpec(
    val occurrenceId: String,
    val fireAtMs: Long,
    val title: String,
    val body: String,
    val soundIntervalSeconds: Int,
    // true = full alarm (looping sound + full-screen until Done); false = a normal
    // notification that sounds once.
    val alarm: Boolean,
    // true = stays put / re-appears if swiped away; false = ordinary dismissable.
    val ongoing: Boolean,
    // Chosen sound URI for the FIRST fire ("" = system default for the type).
    val soundUri: String,
    // The title soundUri was picked under, or "" when it was picked on THIS device.
    // A reminder's own tone may have been chosen on another phone, where
    // content://media ids mean something else or nothing at all, so the title is how
    // SoundResolver finds the tone by name before falling back. See SoundResolver.
    val soundTitle: String = "",
    // Tone for the follow-up nags — each re-sound while still unconfirmed.
    // "" = reuse soundUri, so an unset nag tone behaves exactly as before.
    // Only used when soundIntervalSeconds > 0; an alarm loops one continuous tone.
    val nagSoundUri: String = "",
    // The title nagSoundUri was picked under; see soundTitle.
    val nagSoundTitle: String = "",
    // Parent reminder id, so tapping the notification can open its editor.
    val reminderId: String = "",
    // true = an escalation alarm the user may silence back to a soft nag; false for
    // inherent ALARM reminders (no softer level to fall back to).
    val canSilence: Boolean = false,
    // Shade prominence (visual only): "INHERIT" (device default), "NORMAL", or
    // "MINIMIZED". Ignored for alarms/escalations, which always stay prominent.
    val shadeProminence: String = "INHERIT",
    // The reminder has no schedule: its firing stacks with the other unscheduled ones
    // rather than showing on its own (visual only; see AlarmService.groupFor).
    val unscheduled: Boolean = false,
    // When the reminder was last edited (epoch ms, 0 = unknown): orders it within its
    // shade stack (visual only; see ShadeOrder).
    val editedAtMs: Long = 0L,
    // Whether Done asks "Confirm done / Not yet" before it acknowledges. Resolved by
    // the server for this device's user (their own setting, and a checklist with
    // items left always confirms), so this side only obeys it. True when unknown:
    // an older server, or a firing learned from a push, keeps the two-tap guard.
    val confirmDone: Boolean = true,
    // Optional display metadata from a newer server, never an inferred alarm rule.
    val bodyTemplate: String = "",
    val baseBody: String = ""
) {
    /** Refreshes editable notification fields while preserving local escalation and silence state. */
    fun refreshNotificationFrom(stored: AlarmSpec): AlarmSpec = copy(
        title = stored.title,
        body = stored.body,
        bodyTemplate = stored.bodyTemplate,
        baseBody = stored.baseBody,
        soundIntervalSeconds = stored.soundIntervalSeconds,
        soundUri = if (alarm) soundUri else stored.soundUri,
        soundTitle = if (alarm) soundTitle else stored.soundTitle,
        nagSoundUri = stored.nagSoundUri,
        nagSoundTitle = stored.nagSoundTitle,
        shadeProminence = if (alarm) shadeProminence else stored.shadeProminence,
        unscheduled = stored.unscheduled,
        editedAtMs = stored.editedAtMs,
        confirmDone = stored.confirmDone
    )

    fun toJson(): JSONObject = JSONObject()
        .put("occurrenceId", occurrenceId)
        .put("fireAtMs", fireAtMs)
        .put("title", title)
        .put("body", body)
        .put("bodyTemplate", bodyTemplate)
        .put("baseBody", baseBody)
        .put("soundIntervalSeconds", soundIntervalSeconds)
        .put("alarm", alarm)
        .put("ongoing", ongoing)
        .put("soundUri", soundUri)
        .put("soundTitle", soundTitle)
        .put("nagSoundUri", nagSoundUri)
        .put("nagSoundTitle", nagSoundTitle)
        .put("reminderId", reminderId)
        .put("canSilence", canSilence)
        .put("shadeProminence", shadeProminence)
        .put("unscheduled", unscheduled)
        .put("editedAtMs", editedAtMs)
        .put("confirmDone", confirmDone)

    companion object {
        fun fromJson(json: JSONObject?): AlarmSpec? {
            if (json == null) return null
            val occurrenceId = json.optString("occurrenceId").ifEmpty { return null }
            if (!json.has("fireAtMs")) return null
            return AlarmSpec(
                occurrenceId = occurrenceId,
                fireAtMs = json.optLong("fireAtMs"),
                title = json.optString("title", "Reminder"),
                body = json.optString("body", ""),
                bodyTemplate = json.optString("bodyTemplate", ""),
                baseBody = json.optString("baseBody", ""),
                soundIntervalSeconds = json.optInt("soundIntervalSeconds", 0),
                alarm = json.optBoolean("alarm", false),
                ongoing = json.optBoolean("ongoing", true),
                soundUri = json.optString("soundUri", ""),
                soundTitle = json.optString("soundTitle", ""),
                nagSoundUri = json.optString("nagSoundUri", ""),
                nagSoundTitle = json.optString("nagSoundTitle", ""),
                reminderId = json.optString("reminderId", ""),
                canSilence = json.optBoolean("canSilence", false),
                shadeProminence = json.optString("shadeProminence", "INHERIT"),
                unscheduled = json.optBoolean("unscheduled", false),
                editedAtMs = json.optLong("editedAtMs", 0L),
                confirmDone = json.optBoolean("confirmDone", true)
            )
        }
    }
}
