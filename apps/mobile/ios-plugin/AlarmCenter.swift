import AlarmKit
import AppIntents
import CryptoKit
import Foundation
import SwiftUI
import UserNotifications

/// What AlarmKit carries with each alarm.
struct ReminderAlarm: AlarmMetadata {
    let occurrenceId: String
    let reminderId: String
}

/// Makes iOS hold exactly what `AlarmPlanner` wants: AlarmKit for alarms, which ring through
/// silent mode and Focus, and local notifications for everything else.
actor AlarmCenter {
    static let shared = AlarmCenter()

    private let store = AlarmStore.shared
    private let notifications = UNUserNotificationCenter.current()

    // MARK: Commands

    /// Replace every alarm with the server's set.
    func replaceAll(_ incoming: [AlarmSpec]) async {
        let gone = store.update { state -> [String] in
            // The server lists a reminder until it hears of its Done or Snooze.
            let handled = Set((state.acks + state.snoozes.map(\.occurrenceId)).map(Self.base))
            let specs = incoming.filter { !handled.contains(Self.base($0.occurrenceId)) }
            let live = Set(specs.map(\.occurrenceId))
            let gone = state.specs.map(\.occurrenceId).filter { !live.contains($0) }
            state.specs = specs
            state.armed.formIntersection(live)
            state.announced.formIntersection(live)
            return gone
        }
        removeDelivered(gone)
        await arm()
    }

    /// Done on this device. The alert goes at once; the server hears about it straight after, or
    /// when `AlarmSync` or the page next gets through.
    func done(_ occurrenceId: String) async {
        store.update { $0.acks.append(occurrenceId) }
        await remove(occurrenceId)
        await AlarmSync.shared.deliverAction()
    }

    func snooze(_ occurrenceId: String, minutes: Int) async {
        store.update { $0.snoozes.append(.init(occurrenceId: occurrenceId, until: .now.addingTimeInterval(Double(minutes) * 60))) }
        await remove(occurrenceId)
        await AlarmSync.shared.deliverAction()
    }

    /// Forget an occurrence and its escalation, wherever it was handled.
    func remove(_ occurrenceId: String) async {
        let base = Self.base(occurrenceId)
        let ids = [base, base + Self.escalationSuffix]
        store.update { state in
            state.specs.removeAll { ids.contains($0.occurrenceId) }
            state.armed.subtract(ids)
            state.announced.subtract(ids)
        }
        removeDelivered(ids)
        await arm()
    }

    func removeAll() async {
        // The language and theme belong to the device, not the account.
        store.update { $0 = .init(locale: $0.locale, appearance: $0.appearance) }
        notifications.removeAllDeliveredNotifications()
        await arm()
    }

    // MARK: Arming

    private var lastArming: Task<Void, Never>?
    private var waitingArming: Task<Void, Never>?

    /// Bring iOS in line with the plan. Safe to call at any time: an alert that is already
    /// right is left alone, so a resync neither re-sounds nor delays anything.
    ///
    /// Arming waits on iOS many times, and an actor lets other calls in while it waits, so runs
    /// go one at a time: otherwise an older plan could finish last. Calls made while one is
    /// already waiting share it, because it plans only when it starts.
    func arm() async {
        if let waitingArming { return await waitingArming.value }
        let previous = lastArming
        let task = Task {
            await previous?.value
            waitingArming = nil
            await armNow()
        }
        waitingArming = task
        lastArming = task
        await task.value
    }

    private func armNow(now: Date = .now) async {
        // Before the first unlock after a restart the alarms cannot be read. What iOS holds is
        // right; arming from nothing would cancel it.
        guard store.isReadable else { return AlarmLog.info("Not armed: the device has not been unlocked yet") }
        let canRing = AlarmManager.shared.authorizationState == .authorized
        let ringsHeld = Set(((try? AlarmManager.shared.alarms) ?? []).filter { $0.state == .scheduled }.map(\.id))
        let pending = await notifications.pendingNotificationRequests()
        let heldIds = Set(pending.map(\.identifier))
        let canNotify = await notifications.notificationSettings().authorizationStatus == .authorized
        let plan = store.update { state -> AlarmPlanner.Plan in
            for spec in state.specs where spec.fireAt <= now && state.armed.contains(spec.occurrenceId) {
                // Armed moments ago and still waiting to sound: not shown yet.
                let waiting = AlarmPlanner.firstAlertIds(spec).contains {
                    heldIds.contains($0) || ringsHeld.contains(Self.ringId($0, spec))
                }
                if !waiting { state.announced.insert(spec.occurrenceId) }
            }
            // A repeat whose text has changed is armed again, and so starts again.
            let repeatsHeld = Set(
                pending.filter { request in
                    state.specs.contains { request.identifier.hasPrefix($0.occurrenceId + "#") && $0.matches(request) }
                }.map(\.identifier))
            let plan = AlarmPlanner.plan(
                specs: state.specs, announced: state.announced,
                repeating: state.repeating.filter { repeatsHeld.contains($0.key) }, canRing: canRing, now: now)
            state.repeating = plan.notifications.reduce(into: [:]) { since, alert in
                if let every = alert.every { since[alert.id] = alert.at.addingTimeInterval(-every) }
            }
            // iOS refuses notifications that are not allowed. Counting one as armed would make a
            // reminder that comes due meanwhile look as if it had been shown.
            state.armed.formUnion((plan.rings + (canNotify ? plan.notifications : [])).map(\.spec.occurrenceId))
            return plan
        }
        // An alarm iOS will not take still has to be noticed.
        let refused = await armRings(plan.rings)
        if canNotify { await armNotifications(plan.notifications + refused, held: pending) }
        await keepNewestDelivered()
        AlarmLog.info(
            "Armed \(plan.rings.count) rings and \(canNotify ? plan.notifications.count : 0) notifications")
    }

    /// Returns the rings AlarmKit refused.
    private func armRings(_ planned: [AlarmPlanner.Planned]) async -> [AlarmPlanner.Planned] {
        let manager = AlarmManager.shared
        let wanted = Dictionary(planned.map { (Self.ringId($0.id, $0.spec), $0) }, uniquingKeysWith: { a, _ in a })
        let held = (try? manager.alarms) ?? []
        let due = store.read { Set($0.specs.filter { $0.fireAt <= .now }.map(\.occurrenceId)) }
        let ringingIds = ringing
        for alarm in held where wanted[alarm.id] == nil {
            // One that is ringing now is past its time, so it is never in the plan. Leave it
            // alone while its reminder is still waiting, and not if it was snoozed elsewhere.
            if alarm.state == .alerting, let id = ringingIds[alarm.id], due.contains(id) { continue }
            try? manager.cancel(id: alarm.id)
        }
        let heldIds = Set(held.map(\.id))
        var refused: [AlarmPlanner.Planned] = []
        for (id, item) in wanted where !heldIds.contains(id) {
            do {
                _ = try await manager.schedule(id: id, configuration: Self.configuration(for: item))
                ringing[id] = item.spec.occurrenceId
            } catch {
                AlarmLog.error("AlarmKit refused \(item.id): \(error)")
                refused.append(item)
            }
        }
        return refused
    }

    /// Which occurrence an AlarmKit id belongs to; AlarmKit does not give metadata back.
    private var ringing: [UUID: String] {
        get {
            (UserDefaults.standard.dictionary(forKey: "alarmOwners") as? [String: String] ?? [:])
                .reduce(into: [:]) { if let id = UUID(uuidString: $1.key) { $0[id] = $1.value } }
        }
        set {
            let held = Set(((try? AlarmManager.shared.alarms) ?? []).map(\.id))
            UserDefaults.standard.set(
                newValue.filter { held.contains($0.key) }.reduce(into: [:]) { $0[$1.key.uuidString] = $1.value },
                forKey: "alarmOwners")
        }
    }

    private static func configuration(
        for item: AlarmPlanner.Planned
    ) -> AlarmManager.AlarmConfiguration<ReminderAlarm> {
        let spec = item.spec
        let needsConfirm = spec.confirmDone ?? true
        // The system's own Stop only ends this ring: the next one is already armed. Done is the
        // second button, and opens the app when the reminder asks for a confirmation.
        let title = LocalizedStringResource(stringLiteral: spec.title)
        let second = AlarmButton(
            text: needsConfirm ? "\(NativeText.openReminder)" : "\(NativeText.done)", textColor: .white,
            systemImageName: needsConfirm ? "arrow.up.forward.app" : "checkmark")
        let alert: AlarmPresentation.Alert
        if #available(iOS 26.1, *) {
            alert = .init(title: title, secondaryButton: second, secondaryButtonBehavior: .custom)
        } else {
            alert = .init(
                title: title,
                stopButton: AlarmButton(text: "\(NativeText.stop)", textColor: .white, systemImageName: "stop.fill"),
                secondaryButton: second, secondaryButtonBehavior: .custom)
        }
        return .alarm(
            schedule: .fixed(item.at),
            attributes: AlarmAttributes(
                presentation: AlarmPresentation(alert: alert),
                metadata: ReminderAlarm(occurrenceId: spec.occurrenceId, reminderId: spec.reminderId),
                tintColor: Appearance.alarmTint),
            stopIntent: RingStoppedIntent(occurrenceId: spec.occurrenceId),
            secondaryIntent: needsConfirm
                ? OpenReminderIntent(reminderId: spec.reminderId) as any LiveActivityIntent
                : ReminderDoneIntent(occurrenceId: spec.occurrenceId))
    }

    private func armNotifications(_ planned: [AlarmPlanner.Planned], held: [UNNotificationRequest]) async {
        let wanted = Dictionary(planned.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let keep = Set(
            held.filter { request in wanted[request.identifier]?.spec.matches(request) ?? false }
                .map(\.identifier))
        notifications.removePendingNotificationRequests(
            withIdentifiers: held.map(\.identifier).filter { !keep.contains($0) })
        for (id, item) in wanted where !keep.contains(id) {
            let content = UNMutableNotificationContent()
            content.title = item.spec.title
            content.body = item.spec.body
            content.sound = .default
            content.threadIdentifier = item.spec.reminderId
            content.categoryIdentifier = NotificationActions.category(confirm: item.spec.confirmDone ?? true)
            content.userInfo = ["occurrenceId": item.spec.occurrenceId, "reminderId": item.spec.reminderId]
            content.interruptionLevel = .timeSensitive
            let trigger = UNTimeIntervalNotificationTrigger(
                timeInterval: item.every ?? max(item.at.timeIntervalSinceNow, 0.5), repeats: item.every != nil)
            do {
                try await notifications.add(
                    UNNotificationRequest(identifier: id, content: content, trigger: trigger))
            } catch {
                AlarmLog.error("Notification \(id) could not be armed: \(error.localizedDescription)")
            }
        }
    }

    /// Leave one alert on screen for each reminder; a chain leaves one behind every time.
    private func keepNewestDelivered() async {
        let delivered = await notifications.deliveredNotifications().sorted { $0.date > $1.date }
        var seen: Set<String> = []
        let older = delivered.filter {
            guard let id = $0.request.content.userInfo["occurrenceId"] as? String else { return false }
            return !seen.insert(id).inserted
        }
        if !older.isEmpty {
            notifications.removeDeliveredNotifications(withIdentifiers: older.map(\.request.identifier))
        }
    }

    private func removeDelivered(_ occurrenceIds: [String]) {
        guard !occurrenceIds.isEmpty else { return }
        let prefixes = occurrenceIds.map { $0 + "#" }
        notifications.getDeliveredNotifications { delivered in
            let ids = delivered.map(\.request.identifier).filter { id in prefixes.contains { id.hasPrefix($0) } }
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ids)
        }
    }

    // MARK: Ids

    /// Kept in step with `ESC_SUFFIX` in packages/shared/src/device-alarms.ts.
    static let escalationSuffix = "::esc"

    static func base(_ occurrenceId: String) -> String {
        occurrenceId.hasSuffix(escalationSuffix)
            ? String(occurrenceId.dropLast(escalationSuffix.count)) : occurrenceId
    }

    /// AlarmKit wants a UUID and shows nothing of what it holds, so derive one from all that a ring
    /// says: the same ring always has the same one, and a renamed reminder gets another.
    static func ringId(_ id: String, _ spec: AlarmSpec) -> UUID {
        let b = Array(SHA256.hash(data: Data("\(id)|\(spec.confirmDone ?? true)|\(spec.title)".utf8)))
        return UUID(uuid: (b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]))
    }
}

extension AlarmSpec {
    /// Whether a pending notification still says what this alarm says.
    fileprivate func matches(_ request: UNNotificationRequest) -> Bool {
        request.content.title == title && request.content.body == body
            && request.content.categoryIdentifier == NotificationActions.category(confirm: confirmDone ?? true)
    }
}
