import Foundation

/// One alarm as the page hands it over (`ScheduledAlarm` in apps/web/src/native/alarmBridge.ts).
/// Only what iOS uses is decoded; Android-only fields such as shade prominence are ignored.
struct AlarmSpec: Codable, Hashable, Sendable {
    /// The occurrence id, with the `::esc` suffix for an escalation.
    let occurrenceId: String
    let reminderId: String
    let fireAtMs: Double
    let title: String
    let body: String
    /// Seconds between follow-ups of a notification; 0 sounds once.
    let soundIntervalSeconds: Double
    /// Rings as an alarm until Done, instead of showing a notification.
    let alarm: Bool
    /// Whether Done must be confirmed. Absent from an older server, which means yes.
    let confirmDone: Bool?
    /// No due date: the reminder nags but marks no moment.
    let unscheduled: Bool?

    var fireAt: Date { Date(timeIntervalSince1970: fireAtMs / 1000) }
}
