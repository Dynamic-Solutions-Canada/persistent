import AlarmKit
import Capacitor
import UIKit
import UserNotifications

/// The iOS side of `AlarmPlugin` (apps/web/src/native/alarmBridge.ts). Methods that mean
/// nothing on iOS are left out, so the page gets Capacitor's `UNIMPLEMENTED` as it does from
/// an older Android host.
@objc(AlarmPlugin)
final class AlarmPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "AlarmPlugin"
    let jsName = "AlarmPlugin"
    let pluginMethods: [CAPPluginMethod] = [
        "scheduleAll", "cancel", "cancelAll", "silence", "drainPendingAcks", "drainPendingSnoozes",
        "drainPendingSilences", "consumePendingNavigation", "alarmReadiness", "requestPermission",
        "openPermissionSettings", "openInBrowser", "setSyncConfig", "setLocale",
        "setAppearance", "readNotices",
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    override func load() {
        Task { @MainActor [weak self] in
            PendingNavigation.onChange = { self?.notifyListeners("pendingNavigation", data: [:]) }
        }
    }

    @objc func scheduleAll(_ call: CAPPluginCall) {
        do {
            let data = try JSONSerialization.data(withJSONObject: call.getArray("alarms") ?? [])
            let specs = try JSONDecoder().decode([AlarmSpec].self, from: data)
            finish(call) { await AlarmCenter.shared.replaceAll(specs) }
        } catch {
            call.reject("The alarms could not be read", nil, error)
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        guard let id = call.getString("occurrenceId") else { return call.reject("occurrenceId is missing") }
        finish(call) { await AlarmCenter.shared.remove(id) }
    }

    @objc func cancelAll(_ call: CAPPluginCall) {
        // The page calls this on sign-out, before it ends the session on the server.
        finish(call) {
            await AlarmSync.shared.forgetDevice()
            SessionMirror.clear()
            await UIApplication.shared.unregisterForRemoteNotifications()
            await AlarmCenter.shared.removeAll()
        }
    }

    /// Quieten an escalation. The resync that follows brings back the reminder's own nag.
    @objc func silence(_ call: CAPPluginCall) {
        guard let id = call.getString("occurrenceId") else { return call.reject("occurrenceId is missing") }
        guard id.hasSuffix(AlarmCenter.escalationSuffix) else { return call.resolve() }
        finish(call) { await AlarmCenter.shared.remove(id) }
    }

    // The page posts each action once and forgets it, which would lose a Done made offline. So the
    // app delivers its own queue, keeping what does not get through, and the page gets nothing.

    @objc func drainPendingAcks(_ call: CAPPluginCall) {
        Task {
            await AlarmSync.shared.sendQueued()
            call.resolve(["occurrenceIds": []])
        }
    }

    @objc func drainPendingSnoozes(_ call: CAPPluginCall) { call.resolve(["snoozes": []]) }

    @objc func drainPendingSilences(_ call: CAPPluginCall) { call.resolve(["occurrenceIds": []]) }

    @objc func consumePendingNavigation(_ call: CAPPluginCall) {
        call.resolve(AlarmStore.shared.update { state -> [String: String] in
            defer { (state.openReminderId, state.openPath) = ("", "") }
            return ["reminderId": state.openReminderId, "path": state.openPath]
        })
    }

    /// What `AlarmSync` needs while the page is not running. The page's tones are Android's.
    @objc func setSyncConfig(_ call: CAPPluginCall) {
        guard let address = call.getString("apiBaseUrl") else { return call.reject("apiBaseUrl is missing") }
        AlarmStore.shared.update { $0.apiBaseUrl = address }
        finish(call) {
            if let base = URL(string: address) { await SessionMirror.save(for: base) }
            await UIApplication.shared.registerForRemoteNotifications()
        }
    }

    @objc func setLocale(_ call: CAPPluginCall) {
        let locale = call.getObject("locale")?["resolvedLocale"] as? String
        AlarmStore.shared.update { $0.locale = locale }
        NotificationActions.shared.refreshButtons()
        call.resolve()
    }

    @objc func setAppearance(_ call: CAPPluginCall) {
        do {
            let data = try JSONSerialization.data(withJSONObject: call.getObject("appearance") ?? [:])
            let appearance = try JSONDecoder().decode(Appearance.self, from: data)
            AlarmStore.shared.update { $0.appearance = appearance }
            Task { @MainActor [weak self] in
                if let window = self?.bridge?.viewController?.view.window {
                    appearance.apply(to: window, webView: self?.webView)
                }
                call.resolve()
            }
        } catch {
            call.reject("The appearance could not be read", nil, error)
        }
    }

    @objc func readNotices(_ call: CAPPluginCall) {
        guard let file = Bundle.main.url(forResource: "third-party-notices", withExtension: "txt"),
            let text = try? String(contentsOf: file, encoding: .utf8)
        else { return call.reject("This build has no notices") }
        call.resolve(["text": text])
    }

    /// `fullScreen`, `overlay` and `battery` are Android grants and are reported as held.
    /// `exactAlarms` is the AlarmKit permission.
    @objc func alarmReadiness(_ call: CAPPluginCall) {
        Task {
            let settings = await UNUserNotificationCenter.current().notificationSettings()
            call.resolve([
                "notifications": settings.authorizationStatus == .authorized,
                "exactAlarms": AlarmManager.shared.authorizationState == .authorized,
                "fullScreen": true, "overlay": true, "battery": true,
            ])
        }
    }

    /// Ask for one permission. iOS shows each question once, ever; after that this answers at once.
    @objc func requestPermission(_ call: CAPPluginCall) {
        let alarms = call.getString("grant") == "exactAlarms"
        finish(call) {
            do {
                if alarms {
                    _ = try await AlarmManager.shared.requestAuthorization()
                } else {
                    _ = try await UNUserNotificationCenter.current().requestAuthorization(
                        options: [.alert, .sound, .badge])
                }
            } catch {
                AlarmLog.error("Permission request failed: \(error.localizedDescription)")
            }
            await AlarmCenter.shared.arm()
        }
    }

    @objc func openPermissionSettings(_ call: CAPPluginCall) {
        let page =
            call.getString("grant") == "notifications"
            ? UIApplication.openNotificationSettingsURLString : UIApplication.openSettingsURLString
        open(URL(string: page)) { call.resolve(["opened": $0]) }
    }

    /// Open one of the app's own pages in the browser; any other address is refused.
    @objc func openInBrowser(_ call: CAPPluginCall) {
        guard let url = call.getString("url").flatMap(URL.init(string:)),
            let home = bridge?.config.serverURL,
            url.scheme == home.scheme, url.host() == home.host(), url.port == home.port
        else { return call.reject("Only Persistent's own pages can be opened") }
        open(url) { $0 ? call.resolve() : call.reject("The browser did not open") }
    }

    private func open(_ url: URL?, then done: @escaping @MainActor (Bool) -> Void) {
        Task { @MainActor in
            guard let url else { return done(false) }
            done(await UIApplication.shared.open(url))
        }
    }

    private func finish(_ call: CAPPluginCall, _ work: @escaping @Sendable () async -> Void) {
        Task {
            await work()
            call.resolve()
        }
    }
}
