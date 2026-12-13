#if DEBUG
    import AlarmKit
    import Foundation
    import UserNotifications

    /// Arms synthetic reminders without a server, for checking alerts in the Simulator:
    /// `simctl launch <device> <bundle id> -rehearse alarm|done|nag -seconds 20`.
    enum AlarmRehearsal {
        static func runIfAsked() {
            guard let kind = UserDefaults.standard.string(forKey: "rehearse") else { return }
            let seconds = max(UserDefaults.standard.double(forKey: "seconds"), 5)
            Task {
                _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
                let access = try? await AlarmManager.shared.requestAuthorization()
                AlarmLog.info("Rehearsal \(kind): AlarmKit access \(String(describing: access))")
                await AlarmCenter.shared.removeAll()
                await AlarmCenter.shared.replaceAll([
                    AlarmSpec(
                        occurrenceId: "rehearsal", reminderId: "rehearsal",
                        fireAtMs: Date.now.addingTimeInterval(seconds).timeIntervalSince1970 * 1000,
                        title: "Take vitamin D 100%", body: "1000 IU", soundIntervalSeconds: 60,
                        alarm: kind != "nag", confirmDone: kind == "alarm", unscheduled: nil)
                ])
            }
        }
    }
#endif
