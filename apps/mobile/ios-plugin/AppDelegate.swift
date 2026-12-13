import Capacitor
import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        NotificationActions.shared.register()
        AlarmSync.registerRefresh()
        #if DEBUG
            AlarmRehearsal.runIfAsked()
        #endif
        Task { await AlarmCenter.shared.arm() }
        // Signed in: Apple may have given this device a new address since the last launch.
        if AlarmStore.shared.read(\.apiBaseUrl) != nil { application.registerForRemoteNotifications() }
        return true
    }

    func application(
        _ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
    ) {
        let token = deviceToken.map { String(format: "%02x", $0) }.joined()
        // Asked again on every sync of the page, and nearly always the same answer.
        guard AlarmSync.shared.needsRegistration(for: token) else { return }
        AlarmStore.shared.update { $0.pushToken = token }
        Task { await AlarmSync.shared.run() }
    }

    func application(
        _ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error
    ) {
        AlarmLog.error("No push address: \(error.localizedDescription)")
    }

    /// Something changed on the server. The push says no more than that; the alarms are fetched.
    func application(
        _ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any],
        fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
    ) {
        AlarmLog.info("Woken by a push")
        Task { @MainActor in completionHandler(await AlarmSync.shared.run() ? .newData : .failed) }
    }
}

/// The page's web view, with Persistent's own plugins added to Capacitor's.
final class MainViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(AlarmPlugin())
        bridge?.registerPluginInstance(AppleSignInPlugin())
    }

    /// The last theme, before the page has loaded to say so.
    override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        guard let window = view.window else { return }
        AlarmStore.shared.read(\.appearance)?.apply(to: window, webView: webView)
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(
        _ scene: UIScene, willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let windowScene = scene as? UIWindowScene else { return }
        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = MainViewController()
        window?.makeKeyAndVisible()
        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func sceneWillEnterForeground(_ scene: UIScene) {
        Task { await AlarmCenter.shared.arm() }
    }

    func sceneDidEnterBackground(_ scene: UIScene) { AlarmSync.scheduleRefresh() }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
