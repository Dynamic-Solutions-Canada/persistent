import Foundation

/// Decides what to arm with iOS for a set of alarms. Pure, so the rules are unit tested
/// (`ios-tests/AlarmPlannerTests.swift`) without a device.
///
/// iOS gives an app no reliable moment to run when an alert is dismissed: some ways of
/// dismissing an AlarmKit alarm call neither of its intents, and a notification swiped away
/// reports nothing. So nothing here reacts to a dismissal. Every follow-up is armed ahead of
/// time and cancelled when the reminder is done, which is what makes it come back.
///
/// iOS can repeat a notification forever in one slot, replacing the last one on screen, but not
/// from a future start. So a reminder not yet due gets a chain of follow-ups, and one that is due
/// gets the repeat as soon as the app has any chance to arm it.
///
/// Times are derived from the alarm's own instant (`fireAt + n * interval`) and ids from the
/// occurrence and that time, so planning twice gives the same answer and a resync changes nothing,
/// while a reminder that moved, such as one snoozed elsewhere, gets new ids and loses the old ones.
struct AlarmPlanner {
    /// iOS keeps an app's soonest 64 pending local notifications and silently drops the rest.
    static let notificationLimit = 64
    /// How often an unanswered alarm rings again.
    static let alarmRepeat: TimeInterval = 5 * 60
    /// Rings armed ahead for one alarm. Each resync, stop or launch tops the chain up.
    static let ringsPerAlarm = 6
    /// Rings armed ahead across all alarms, well under any limit AlarmKit has shown.
    static let ringLimit = 60
    /// The shortest repeat iOS accepts.
    static let shortestRepeat: TimeInterval = 60

    struct Planned: Hashable, Sendable {
        /// Stable: the occurrence and when it sounds.
        let id: String
        let spec: AlarmSpec
        let at: Date
        /// Repeats at this interval from `at` on, until cancelled.
        var every: TimeInterval?
    }

    struct Plan: Equatable, Sendable {
        var rings: [Planned] = []
        var notifications: [Planned] = []
    }

    /// - Parameters:
    ///   - announced: occurrences this device has already shown, so one that came due while the
    ///     device was offline is shown once, late, and not again on every sync.
    ///   - repeating: when each repeating alert iOS still holds was armed, by id.
    ///   - canRing: whether AlarmKit is allowed. Without it an alarm becomes a notification that
    ///     keeps coming back, because the alternative is silence.
    static func plan(
        specs: [AlarmSpec], announced: Set<String>, repeating: [String: Date] = [:], canRing: Bool = true, now: Date
    ) -> Plan {
        let rings = specs.filter { $0.alarm && canRing }.map {
            chain(
                $0, every: alarmRepeat, announced: announced.contains($0.occurrenceId), now: now, count: ringsPerAlarm)
        }
        let notifications = specs.filter { !($0.alarm && canRing) }.map { spec in
            let interval = spec.alarm ? alarmRepeat : spec.soundIntervalSeconds
            let shown = announced.contains(spec.occurrenceId)
            return spec.fireAt <= now && interval >= shortestRepeat
                ? nagging(spec, every: interval, announced: shown, repeating: repeating, now: now)
                : chain(spec, every: interval, announced: shown, now: now, count: notificationLimit)
        }
        return Plan(rings: fit(rings, limit: ringLimit), notifications: fit(notifications, limit: notificationLimit))
    }

    /// Every spec gets its next alert before any spec gets a second one, so a reminder nagging
    /// every minute cannot push tomorrow's first alert out of the limit.
    private static func fit(_ alerts: [[Planned]], limit: Int) -> [Planned] {
        let order: (Planned, Planned) -> Bool = { ($0.at, $0.id) < ($1.at, $1.id) }
        let kept = alerts.compactMap(\.first).sorted(by: order).prefix(limit)
        let followUps = alerts.flatMap { $0.dropFirst() }.sorted(by: order)
        return (kept + followUps.prefix(limit - kept.count)).sorted(by: order)
    }

    /// Alerts at fixed instants: the next ones still to come, after a late one if it was missed.
    private static func chain(
        _ spec: AlarmSpec, every interval: TimeInterval, announced: Bool, now: Date, count: Int
    ) -> [Planned] {
        var planned = late(spec, announced: announced, now: now)
        guard interval > 0 else {
            if spec.fireAt > now { planned.append(step(0, of: spec, every: 0)) }
            return planned
        }
        let next = nextStep(of: spec, every: interval, after: now)
        planned.append(contentsOf: (next..<next + count - planned.count).map { step($0, of: spec, every: interval) })
        return planned
    }

    /// The alerts of a reminder that is already due: one repeating alert for as long as it takes.
    /// It starts an interval after it is first armed, so the alert due before then stays on its own.
    private static func nagging(
        _ spec: AlarmSpec, every interval: TimeInterval, announced: Bool, repeating: [String: Date], now: Date
    ) -> [Planned] {
        let id = "\(spec.occurrenceId)#every\(Int(interval))"
        let since = repeating[id] ?? now
        let forever = Planned(id: id, spec: spec, at: since.addingTimeInterval(interval), every: interval)
        let bridge = step(nextStep(of: spec, every: interval, after: since), of: spec, every: interval)
        return late(spec, announced: announced, now: now) + [forever]
            + (bridge.at > now && bridge.at < forever.at ? [bridge] : [])
    }

    /// Came due while this device could not know: show it now.
    private static func late(_ spec: AlarmSpec, announced: Bool, now: Date) -> [Planned] {
        guard spec.fireAt <= now, !announced else { return [] }
        return [Planned(id: lateId(spec), spec: spec, at: now.addingTimeInterval(1))]
    }

    private static func step(_ n: Int, of spec: AlarmSpec, every interval: TimeInterval) -> Planned {
        let at = spec.fireAt.addingTimeInterval(Double(n) * interval)
        return Planned(id: id(of: spec, at: at), spec: spec, at: at)
    }

    /// The ids its first alert can have: on time, or late. While iOS still holds either, the
    /// reminder has not been shown.
    static func firstAlertIds(_ spec: AlarmSpec) -> [String] { [id(of: spec, at: spec.fireAt), lateId(spec)] }

    private static func id(of spec: AlarmSpec, at date: Date) -> String {
        "\(spec.occurrenceId)#\(Int(date.timeIntervalSince1970))"
    }

    private static func lateId(_ spec: AlarmSpec) -> String { "\(spec.occurrenceId)#late\(Int(spec.fireAtMs / 1000))" }

    private static func nextStep(of spec: AlarmSpec, every interval: TimeInterval, after date: Date) -> Int {
        spec.fireAt > date ? 0 : Int((date.timeIntervalSince(spec.fireAt) / interval).rounded(.down)) + 1
    }
}
