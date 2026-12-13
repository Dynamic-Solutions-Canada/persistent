import os

/// Native log lines. Never pass reminder text, only ids and counts.
enum AlarmLog {
    private static let logger = Logger(subsystem: "ca.dynamicsolutions.persistent", category: "alarms")
    static func info(_ message: String) { logger.info("\(message, privacy: .public)") }
    static func error(_ message: String) { logger.error("\(message, privacy: .public)") }
}
