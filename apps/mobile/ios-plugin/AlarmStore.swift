import Foundation

/// What the alarms need to survive the app being closed: the alarms themselves, which ones
/// this device has shown, and the actions taken natively that the server has not heard yet.
///
/// One small JSON file. Alarm actions run while the device may be locked, so it is readable
/// after the first unlock and never included in a backup.
final class AlarmStore: @unchecked Sendable {
    struct Snooze: Codable, Equatable {
        let occurrenceId: String
        let until: Date

        /// What is left of it, so one that waited for a connection still ends when it was set to.
        func minutesLeft(now: Date = .now) -> Int { max(1, Int((until.timeIntervalSince(now) / 60).rounded(.up))) }
    }

    struct State: Codable, Equatable {
        var specs: [AlarmSpec] = []
        /// Occurrences already armed, so one that has since come due counts as shown.
        var armed: Set<String> = []
        var announced: Set<String> = []
        /// When each repeating notification was armed, by its id.
        var repeating: [String: Date] = [:]
        var acks: [String] = []
        var snoozes: [Snooze] = []
        var silences: [String] = []
        var openReminderId = ""
        /// A page to open instead, from a notification about no reminder of one's own.
        var openPath = ""
        /// Where the page was loaded from and its language, for `AlarmSync`. Optional, so a file
        /// written before they existed still reads.
        var apiBaseUrl: String?
        var locale: String?
        /// This device's address at Apple's push service, and what the server was last told.
        var pushToken: String?
        var pushRegistered: String?
        var appearance: Appearance?
    }

    static let shared = AlarmStore(
        file: URL.applicationSupportDirectory.appending(path: "alarms.json"))

    private let file: URL
    private let lock = NSLock()
    private var state = State()
    /// False while the file exists but cannot be read: before the first unlock after a restart.
    private var loaded = false

    init(file: URL) {
        self.file = file
        load()
    }

    /// Whether the saved alarms are known. Until then nothing may be armed or saved from them.
    var isReadable: Bool {
        lock.withLock {
            load()
            return loaded
        }
    }

    func read<T>(_ body: (State) -> T) -> T {
        lock.withLock {
            load()
            return body(state)
        }
    }

    @discardableResult
    func update<T>(_ body: (inout State) -> T) -> T {
        lock.withLock {
            load()
            let before = state
            let result = body(&state)
            if state != before, loaded { save() }
            return result
        }
    }

    private func load() {
        guard !loaded else { return }
        if let data = try? Data(contentsOf: file) {
            var saved = (try? JSONDecoder().decode(State.self, from: data)) ?? State()
            // What was done on an alert while the file was locked.
            let acted = !(state.acks.isEmpty && state.snoozes.isEmpty)
            saved.acks += state.acks
            saved.snoozes += state.snoozes
            state = saved
            loaded = true
            if acted { save() }
        } else {
            loaded = !FileManager.default.fileExists(atPath: file.path(percentEncoded: false))
        }
    }

    private func save() {
        do {
            try FileManager.default.createDirectory(
                at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONEncoder().encode(state).write(
                to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            var url = file
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try url.setResourceValues(values)
        } catch {
            AlarmLog.error("Alarm state could not be saved: \(error.localizedDescription)")
        }
    }
}
