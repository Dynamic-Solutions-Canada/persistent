namespace Persistent.Desktop.Notifications;

/// <summary>
/// The guard on a Done that acknowledges on its first click, for a reminder whose
/// owner turned the "Confirm done" step off (docs/notification-behavior.md §1).
/// Acknowledging a toast removes it and the next one moves up under the pointer, so
/// a double click would complete two reminders, the second unseen. With the
/// confirmation on, that second click only arms; without it, it is ignored for
/// <see cref="GuardMs"/> instead. Android and the web guard the same way.
/// </summary>
internal static class SingleTapDoneGuard
{
    /// <summary>How long after one accepted single-click Done another is ignored.</summary>
    internal const long GuardMs = 1000;

    private static readonly object Gate = new();
    private static long _blockedUntilMs;

    /// <summary>
    /// Whether a single-click Done at <paramref name="nowMs"/> (a monotonic
    /// millisecond clock) may acknowledge. An accepted click opens a new window.
    /// </summary>
    internal static bool Accept(long nowMs)
    {
        lock (Gate)
        {
            if (nowMs < _blockedUntilMs) return false;
            _blockedUntilMs = nowMs + GuardMs;
            return true;
        }
    }
}
