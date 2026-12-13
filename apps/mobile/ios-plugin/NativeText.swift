import Foundation

/// The few words the app shows without the page. They come from the shared catalogs
/// (packages/shared/src/messages): scripts/setup-ios.mjs copies the ones named here into
/// `native-text.json`.
enum NativeText {
    static var done: String { text("Done") }
    /// Done, where the app then asks for a confirmation.
    static var doneAsks: String { done + "…" }
    static var openReminder: String { text("Open reminder") }
    static var stop: String { text("Stop") }
    static func snooze(minutes: Int) -> String {
        text("Snooze {{minutes}} min").replacingOccurrences(of: "{{minutes}}", with: String(minutes))
    }

    private static let catalogs: [String: [String: String]] = {
        guard let file = Bundle.main.url(forResource: "native-text", withExtension: "json"),
            let data = try? Data(contentsOf: file),
            let catalogs = try? JSONDecoder().decode([String: [String: String]].self, from: data)
        else {
            AlarmLog.error("native-text.json is missing or unreadable")
            return [:]
        }
        return catalogs
    }()

    /// The English key stands in for anything missing, as on the page.
    private static func text(_ key: String) -> String {
        let chosen = AlarmStore.shared.read(\.locale)
        return catalogs[catalog(for: [chosen].compactMap { $0 } + Locale.preferredLanguages)]?[key] ?? key
    }

    /// The first language there is a catalog for, whatever its region: `fr-CA` reads `fr-FR`.
    static func catalog(for languages: [String], available: [String] = Array(catalogs.keys)) -> String {
        for language in languages {
            let code = Locale(identifier: language).language.languageCode?.identifier
            // The only Chinese catalog is simplified.
            if code == "zh", Locale(identifier: language).language.script?.identifier == "Hant" { continue }
            if let match = available.first(where: { $0 == language })
                ?? available.first(where: { Locale(identifier: $0).language.languageCode?.identifier == code })
            { return match }
        }
        return "en-US"
    }
}
