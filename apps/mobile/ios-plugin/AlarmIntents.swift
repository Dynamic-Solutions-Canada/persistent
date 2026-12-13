import AppIntents

/// The system's Stop button. It ends one ring, not the reminder: the next ring was armed in
/// advance. This only tops the chain up, and nothing depends on iOS calling it.
struct RingStoppedIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Stop this ring"
    static let isDiscoverable = false
    @Parameter(title: "Occurrence") var occurrenceId: String

    init() {}
    init(occurrenceId: String) { self.occurrenceId = occurrenceId }

    func perform() async throws -> some IntentResult {
        AlarmLog.info("Ring stopped; the reminder stays until Done")
        await AlarmCenter.shared.arm()
        return .result()
    }
}

/// Done, for a reminder that asks no confirmation.
struct ReminderDoneIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Mark done"
    static let isDiscoverable = false
    @Parameter(title: "Occurrence") var occurrenceId: String

    init() {}
    init(occurrenceId: String) { self.occurrenceId = occurrenceId }

    func perform() async throws -> some IntentResult {
        await AlarmCenter.shared.done(occurrenceId)
        return .result()
    }
}

/// Open the reminder, where Done asks for its confirmation.
struct OpenReminderIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Open reminder"
    static let isDiscoverable = false
    static let openAppWhenRun = true
    @Parameter(title: "Reminder") var reminderId: String

    init() {}
    init(reminderId: String) { self.reminderId = reminderId }

    func perform() async throws -> some IntentResult {
        await PendingNavigation.open(reminderId: reminderId)
        return .result()
    }
}
