using Persistent.Localization;

namespace Persistent.Desktop.Notifications;

/// <summary>
/// Display-ready description of one notification the Windows host must keep in
/// front of the user. The server owns every reminder and occurrence rule; this
/// record carries only the result needed to present and act on it.
/// </summary>
/// <param name="ConfirmDone">
/// Whether Done arms "Confirm done / Not yet" before it acknowledges. The server
/// resolves it for this account (the person's own setting, and a checklist with
/// items left always confirms); the host only obeys. True when the server did not
/// say, so an older server keeps the two-tap guard.
/// </param>
internal sealed record NotificationOccurrence(
    string OccurrenceId,
    string ReminderId,
    string Title,
    string Body,
    bool Alarm,
    bool CanSilence,
    int SoundIntervalSeconds,
    string? BodyTemplate = null,
    string? BaseBody = null,
    bool ConfirmDone = true)
{
    /// <summary>Only a server-provided presentation marker is translated; reminder text stays unchanged.</summary>
    internal string DisplayBody => BodyTemplate == "escalated"
        ? string.IsNullOrEmpty(BaseBody) ? UiText.Get("Escalated") : UiText.Format("{{body}} (escalated)", ("body", BaseBody))
        : Body;
}

/// <summary>
/// A displayed occurrence plus the last instant Windows was asked to present it.
/// The timestamp drives optional re-sounds without turning presentation state into
/// reminder state.
/// </summary>
internal sealed record TrackedNotification(
    NotificationOccurrence Occurrence,
    DateTimeOffset LastShownAt,
    bool ConfirmingDone = false);
