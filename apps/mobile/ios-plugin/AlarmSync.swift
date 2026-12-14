import BackgroundTasks
import Foundation

/// Keeps the device in step with the server without the page (`SyncClient.kt` on Android):
/// sends what was done on an alert, then fetches the alarms again. It uses the page's own
/// session (`SessionMirror`), and does nothing while nobody is signed in.
actor AlarmSync {
    typealias Send = @Sendable (URLRequest) async throws -> (Data, URLResponse)
    static let shared = AlarmSync()
    private static let refreshTask = "ca.dynamicsolutions.persistent.refresh"

    private let store: AlarmStore
    private let cookie: @Sendable (URL) async -> String?
    private let send: Send
    private let apply: @Sendable ([AlarmSpec]) async -> Void

    init(
        store: AlarmStore = .shared,
        cookie: @escaping @Sendable (URL) async -> String? = SessionMirror.cookie,
        send: @escaping Send = { try await AlarmSync.session.data(for: $0) },
        apply: @escaping @Sendable ([AlarmSpec]) async -> Void = { await AlarmCenter.shared.replaceAll($0) }
    ) {
        self.store = store
        self.cookie = cookie
        self.send = send
        self.apply = apply
    }

    private struct Response: Decodable { let alarms: [AlarmSpec] }

    private var lastRun: Task<Bool, Never>?
    private var waitingRun: Task<Bool, Never>?

    /// Whether the server was reached and the alarms now match it.
    ///
    /// Runs go one at a time, or an answer fetched before a Done could be applied after it. Calls
    /// made while one is already waiting share it, because it reads the queue only when it starts.
    @discardableResult
    func run() async -> Bool {
        if let waitingRun { return await waitingRun.value }
        let previous = lastRun
        let task = Task {
            _ = await previous?.value
            waitingRun = nil
            return await runNow()
        }
        waitingRun = task
        lastRun = task
        return await task.value
    }

    /// Send what is queued, without fetching: the page is about to fetch for itself.
    func sendQueued() async {
        let address = store.read(\.apiBaseUrl)
        guard let base = address.flatMap(URL.init(string:)), let cookie = await cookie(base) else { return }
        _ = await sendActions(to: base, cookie: cookie)
    }

    /// The server does not know this device's address yet, or knows an old one.
    nonisolated func needsRegistration(for token: String) -> Bool {
        store.read { $0.pushToken != token || $0.pushRegistered != Self.registration(token, $0.locale) }
    }

    private static func registration(_ token: String, _ locale: String?) -> String { "\(token) \(locale ?? "")" }

    private func runNow() async -> Bool {
        let (address, locale) = store.read { ($0.apiBaseUrl, $0.locale) }
        guard let base = address.flatMap(URL.init(string:)), let cookie = await cookie(base) else { return false }
        // Until the server knows about a Done, its answer would bring the alert back.
        guard await sendActions(to: base, cookie: cookie) else { return false }
        await registerForPush(at: base, cookie: cookie)

        var url = base.appending(path: "api/sync/occurrences")
        if let locale { url.append(queryItems: [URLQueryItem(name: "locale", value: locale)]) }
        do {
            let (data, response) = try await send(request(url, cookie: cookie))
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard status == 200 else {
                AlarmLog.error("Sync was answered with \(status)")
                return false
            }
            await apply(try JSONDecoder().decode(Response.self, from: data).alarms)
            return true
        } catch {
            AlarmLog.error("Sync failed: \(error.localizedDescription)")
            return false
        }
    }

    private struct Registration: Encodable { let kind: String; let token: String; let locale: String? }

    /// Tell the server where to reach this device, again when the address or language changes.
    /// Push is only a backup, so a failure waits for the next run.
    private func registerForPush(at base: URL, cookie: String) async {
        let (token, locale, told) = store.read { ($0.pushToken, $0.locale, $0.pushRegistered) }
        guard let token else { return }
        let current = Self.registration(token, locale)
        guard current != told else { return }
        #if DEBUG
            let kind = "APNS_SANDBOX"
        #else
            let kind = "APNS"
        #endif
        var request = request(base.appending(path: "api/push/subscriptions"), cookie: cookie)
        request.httpMethod = "POST"
        request.httpBody = try? JSONEncoder().encode(Registration(kind: kind, token: token, locale: locale))
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        do {
            let (_, response) = try await send(request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if status == 201 {
                store.update { $0.pushRegistered = current }
            } else {
                AlarmLog.error("Push registration was answered with \(status)")
            }
        } catch {
            AlarmLog.error("Push registration was not sent: \(error.localizedDescription)")
        }
    }

    /// Take this device off the account before signing out, or a request sent to that account could
    /// still show here. Brief, so that signing out offline is not held up: Apple also refuses
    /// pushes to a device that has unregistered, and the server then forgets it.
    func forgetDevice() async {
        // The server forgets this device either way (this request, or the sign-out after it), so
        // the next sign-in must register it again even when the address has not changed.
        store.update { $0.pushRegistered = nil }
        let (address, token) = store.read { ($0.apiBaseUrl, $0.pushToken) }
        guard let token, let base = address.flatMap(URL.init(string:)), let cookie = await cookie(base) else { return }
        var request = request(base.appending(path: "api/push/subscriptions"), cookie: cookie)
        request.httpMethod = "DELETE"
        request.timeoutInterval = 3
        request.httpBody = try? JSONEncoder().encode(["endpointOrToken": token])
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        do {
            _ = try await send(request)
        } catch {
            AlarmLog.error("The device was not taken off the account: \(error.localizedDescription)")
        }
    }

    /// Deliver an action just taken on an alert. iOS gives the app about 30 seconds for it, which
    /// is room for one more try; after that the next background refresh carries it.
    func deliverAction(retryAfter delay: Duration = .seconds(3)) async {
        if await run() { return }
        guard store.read({ !($0.acks.isEmpty && $0.snoozes.isEmpty && $0.silences.isEmpty) }) else { return }
        try? await Task.sleep(for: delay)
        if await !run() { Self.scheduleRefresh(after: 0) }
    }

    /// Post the queued actions, oldest first. Each leaves the queue only once the server has
    /// it or refuses it for good, so being stopped part-way loses nothing; sending one twice,
    /// or the page sending it too, changes nothing on the server.
    private func sendActions(to base: URL, cookie: String) async -> Bool {
        let queued = store.read { (acks: $0.acks, snoozes: $0.snoozes, silences: $0.silences) }
        var delivered = true
        for id in queued.acks {
            if await post(id, "ack", base, cookie) {
                store.update { $0.acks.removeAll { $0 == id } }
            } else {
                delivered = false
            }
        }
        for snooze in queued.snoozes {
            if await post(snooze.occurrenceId, "snooze", base, cookie, body: ["minutes": snooze.minutesLeft()]) {
                store.update { $0.snoozes.removeAll { $0 == snooze } }
            } else {
                delivered = false
            }
        }
        for id in queued.silences {
            if await post(id, "silence", base, cookie) {
                store.update { $0.silences.removeAll { $0 == id } }
            } else {
                delivered = false
            }
        }
        return delivered
    }

    private func post(
        _ occurrenceId: String, _ action: String, _ base: URL, _ cookie: String, body: [String: Int]? = nil
    ) async -> Bool {
        let id = AlarmCenter.base(occurrenceId)
        var request = request(base.appending(path: "api/occurrences/\(id)/\(action)"), cookie: cookie)
        request.httpMethod = "POST"
        if let body {
            request.httpBody = try? JSONEncoder().encode(body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        do {
            let (_, response) = try await send(request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if !(200..<300).contains(status) { AlarmLog.error("\(action) \(id) was answered with \(status)") }
            // Signed out, throttled or a server fault: worth another try.
            return (200..<500).contains(status) && ![401, 408, 429].contains(status)
        } catch {
            AlarmLog.error("\(action) \(id) was not sent: \(error.localizedDescription)")
            return false
        }
    }

    private func request(_ url: URL, cookie: String) -> URLRequest {
        var request = URLRequest(url: url, timeoutInterval: 10)
        request.setValue(cookie, forHTTPHeaderField: "Cookie")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        return request
    }

    /// Keeps no cookies or cache of its own; the web view owns the session.
    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        return URLSession(configuration: configuration)
    }()

    // MARK: Background refresh

    /// Call before the app finishes launching.
    nonisolated static func registerRefresh() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: refreshTask, using: nil) { task in
            scheduleRefresh()
            let work = Task { task.setTaskCompleted(success: await shared.run()) }
            task.expirationHandler = { work.cancel() }
        }
    }

    /// Ask for a run in the background. iOS picks the time, from how often the app is used.
    nonisolated static func scheduleRefresh(after delay: TimeInterval = 15 * 60) {
        let request = BGAppRefreshTaskRequest(identifier: refreshTask)
        request.earliestBeginDate = .now.addingTimeInterval(delay)
        do {
            try BGTaskScheduler.shared.submit(request)
        } catch {
            // Expected in the Simulator, and when the person turned background refresh off.
            AlarmLog.info("Background refresh is not available: \(error.localizedDescription)")
        }
    }
}
