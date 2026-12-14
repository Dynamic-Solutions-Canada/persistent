import XCTest

@testable import App

final class AlarmSyncTests: XCTestCase {
    /// Answers requests from a table of path to status, and records what was asked.
    private actor Server {
        var statuses: [String: Int] = [:]
        private var failing: Set<String> = []
        private(set) var asked: [String] = []
        private(set) var applied: [[String]] = []

        func answer(_ path: String, with status: Int) { statuses[path] = status }
        func failOnce(_ path: String) { failing.insert(path) }
        func record(_ specs: [AlarmSpec]) { applied.append(specs.map(\.occurrenceId)) }
        func reply(to request: URLRequest) -> (Data, URLResponse) {
            let path = request.url!.path()
            asked.append("\(request.httpMethod!) \(path)")
            let body = """
                {"alarms":[{"occurrenceId":"later","reminderId":"r","fireAtMs":1,"title":"t","body":"",
                "soundIntervalSeconds":0,"alarm":false,"soundKind":"notification","canSilence":false}]}
                """
            let response = HTTPURLResponse(
                url: request.url!, statusCode: failing.remove(path) != nil ? 503 : statuses[path] ?? 200, httpVersion: nil, headerFields: nil)!
            return (Data(body.utf8), response)
        }
    }

    private let server = Server()
    private lazy var store = AlarmStore(
        file: URL.temporaryDirectory.appending(path: "\(UUID().uuidString).json"))

    private func sync(signedIn: Bool = true) -> AlarmSync {
        store.update { $0.apiBaseUrl = "https://example.test" }
        let server = server
        return AlarmSync(
            store: store, cookie: { _ in signedIn ? "persistent_auth=x" : nil },
            send: { await server.reply(to: $0) }, apply: { await server.record($0) })
    }

    func testDoneReachesTheServerBeforeTheAlarmsAreFetched() async {
        store.update { $0.acks = ["a::esc"]; $0.snoozes = [.init(occurrenceId: "b", until: .now.addingTimeInterval(600))] }
        let ok = await sync().run()
        XCTAssertTrue(ok)
        let asked = await server.asked
        XCTAssertEqual(
            asked, ["POST /api/occurrences/a/ack", "POST /api/occurrences/b/snooze", "GET /api/sync/occurrences"])
        let applied = await server.applied
        XCTAssertEqual(applied, [["later"]])
        XCTAssertEqual(store.read(\.acks), [])
    }

    func testAnActionThatDoesNotGetThroughStaysQueuedAndBringsNothingBack() async {
        store.update { $0.acks = ["a"] }
        await server.answer("/api/occurrences/a/ack", with: 503)
        let ok = await sync().run()
        XCTAssertFalse(ok)
        XCTAssertEqual(store.read(\.acks), ["a"])
        let applied = await server.applied
        XCTAssertTrue(applied.isEmpty)
    }

    func testAnActionThatFailsOnceIsTriedAgainWithoutTheApp() async {
        store.update { $0.snoozes = [.init(occurrenceId: "b", until: .now.addingTimeInterval(600))] }
        await server.failOnce("/api/occurrences/b/snooze")
        await sync().deliverAction(retryAfter: .zero)
        XCTAssertEqual(store.read(\.snoozes), [])
        let applied = await server.applied
        XCTAssertEqual(applied, [["later"]])
    }

    func testAnActionOnADeletedReminderIsNotRetriedForever() async {
        store.update { $0.acks = ["a"] }
        await server.answer("/api/occurrences/a/ack", with: 404)
        let ok = await sync().run()
        XCTAssertTrue(ok)
        XCTAssertEqual(store.read(\.acks), [])
    }

    func testASnoozeThatWaitedStillEndsWhenItWasSetTo() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let snooze = AlarmStore.Snooze(occurrenceId: "a", until: now.addingTimeInterval(600))
        XCTAssertEqual(snooze.minutesLeft(now: now), 10)
        XCTAssertEqual(snooze.minutesLeft(now: now.addingTimeInterval(240)), 6)
        XCTAssertEqual(snooze.minutesLeft(now: now.addingTimeInterval(3600)), 1)
    }

    func testTheServerIsToldThePushAddressOnceAndAgainWhenTheLanguageChanges() async {
        store.update { $0.pushToken = "ab12"; $0.locale = "de-DE" }
        await server.answer("/api/push/subscriptions", with: 201)
        let sync = sync()
        await sync.run()
        await sync.run()
        store.update { $0.locale = "fr-FR" }
        await sync.run()
        let asked = await server.asked.filter { $0.contains("subscriptions") }
        XCTAssertEqual(asked.count, 2)
    }

    func testAnOlderAnswerIsNeverAppliedAfterANewerOne() async {
        store.update { $0.apiBaseUrl = "https://example.test" }
        let server = server
        let slowFirst = SlowFirst()
        let sync = AlarmSync(
            store: store, cookie: { _ in "persistent_auth=x" },
            send: { request in
                await slowFirst.wait()
                return await server.reply(to: request)
            }, apply: { await server.record($0) })
        async let older = sync.run()
        try? await Task.sleep(for: .milliseconds(20))
        store.update { $0.acks = ["a"] }
        async let newer = sync.run()
        _ = await (older, newer)
        // The Done goes out only after the first fetch is over and applied.
        let asked = await server.asked
        XCTAssertEqual(
            asked, ["GET /api/sync/occurrences", "POST /api/occurrences/a/ack", "GET /api/sync/occurrences"])
    }

    private actor SlowFirst {
        private var first = true
        func wait() async {
            guard first else { return }
            first = false
            try? await Task.sleep(for: .milliseconds(100))
        }
    }

    func testOpeningTheAppOfflineKeepsADone() async {
        store.update { $0.acks = ["a"] }
        await server.answer("/api/occurrences/a/ack", with: 503)
        await sync().sendQueued()
        XCTAssertEqual(store.read(\.acks), ["a"])
        await server.answer("/api/occurrences/a/ack", with: 200)
        await sync().sendQueued()
        XCTAssertEqual(store.read(\.acks), [])
    }

    func testALockedFileIsNotMistakenForNoAlarms() throws {
        let file = URL.temporaryDirectory.appending(path: "locked \(UUID().uuidString).json")
        AlarmStore(file: file).update { $0.openReminderId = "kept" }
        let path = file.path(percentEncoded: false)
        try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: path)
        let locked = AlarmStore(file: file)
        XCTAssertFalse(locked.isReadable)
        locked.update { $0.acks = ["a"] }
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: path)
        XCTAssertTrue(locked.isReadable)
        XCTAssertEqual(locked.read(\.openReminderId), "kept")
        XCTAssertEqual(locked.read(\.acks), ["a"])
        XCTAssertEqual(AlarmStore(file: file).read(\.acks), ["a"])
        XCTAssertTrue(AlarmStore(file: file.appendingPathExtension("new")).isReadable)
    }

    func testSigningOutTakesTheDeviceOffTheAccount() async {
        store.update { $0.pushToken = "ab12" }
        await sync().forgetDevice()
        let asked = await server.asked
        XCTAssertEqual(asked, ["DELETE /api/push/subscriptions"])
    }

    func testTheNextSignInRegistersTheSameAddressAgain() async {
        store.update { $0.pushToken = "ab12"; $0.pushRegistered = "ab12 " }
        let sync = sync()
        XCTAssertFalse(sync.needsRegistration(for: "ab12"))
        await sync.forgetDevice()
        XCTAssertTrue(sync.needsRegistration(for: "ab12"))
    }

    func testNothingIsSentWhileSignedOut() async {
        store.update { $0.acks = ["a"] }
        let ok = await sync(signedIn: false).run()
        XCTAssertFalse(ok)
        let asked = await server.asked
        XCTAssertTrue(asked.isEmpty)
        XCTAssertEqual(store.read(\.acks), ["a"])
    }
}
