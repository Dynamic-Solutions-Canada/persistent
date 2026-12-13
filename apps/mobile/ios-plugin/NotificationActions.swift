import Foundation
import UserNotifications

/// The buttons on a reminder's notification, and what happens when one is used.
final class NotificationActions: NSObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationActions()
    private static let snoozeMinutes = 10

    static func category(confirm: Bool) -> String { confirm ? "reminder.confirm" : "reminder" }

    /// Call before the app finishes launching, or iOS drops the action that launched it.
    func register() {
        UNUserNotificationCenter.current().delegate = self
        refreshButtons()
    }

    /// Name the buttons again, for a new language.
    func refreshButtons() {
        let center = UNUserNotificationCenter.current()
        let snooze = UNNotificationAction(
            identifier: "snooze", title: NativeText.snooze(minutes: Self.snoozeMinutes))
        center.setNotificationCategories([
            UNNotificationCategory(
                identifier: Self.category(confirm: false),
                actions: [UNNotificationAction(identifier: "done", title: NativeText.done), snooze],
                intentIdentifiers: []),
            // Done asks for a confirmation, which the app shows.
            UNNotificationCategory(
                identifier: Self.category(confirm: true),
                actions: [
                    UNNotificationAction(
                        identifier: "open", title: NativeText.doneAsks, options: .foreground), snooze,
                ],
                intentIdentifiers: []),
        ])
    }

    // Both answers go through the completion handler rather than `async`, whose handler Swift calls
    // on a background thread: UIKit then takes its snapshot there and aborts the app.

    func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .list, .sound])
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let action = response.actionIdentifier
        let info = response.notification.request.content.userInfo
        guard let occurrenceId = info["occurrenceId"] as? String, let reminderId = info["reminderId"] as? String
        else {
            // A pushed share or assignment request, which belongs to no alarm here.
            let path = info["path"] as? String
            Task { @MainActor in
                if let path, action == UNNotificationDefaultActionIdentifier { PendingNavigation.open(path: path) }
                completionHandler()
            }
            return
        }
        Task { @MainActor in
            switch action {
            case "done": await AlarmCenter.shared.done(occurrenceId)
            case "snooze": await AlarmCenter.shared.snooze(occurrenceId, minutes: Self.snoozeMinutes)
            default: PendingNavigation.open(reminderId: reminderId)
            }
            completionHandler()
        }
    }
}

/// Holds the reminder a tap asked for until the page is there to open it.
@MainActor
enum PendingNavigation {
    /// Set by the plugin while the page is running.
    static var onChange: (() -> Void)?

    static func open(reminderId: String) {
        AlarmStore.shared.update { $0.openReminderId = reminderId }
        onChange?()
    }

    /// The page decides which paths it accepts.
    static func open(path: String) {
        AlarmStore.shared.update { $0.openPath = path }
        onChange?()
    }
}
