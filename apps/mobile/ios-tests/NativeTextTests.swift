import XCTest

@testable import App

final class NativeTextTests: XCTestCase {
    private let available = ["de-DE", "en-US", "es-ES", "fr-FR", "ja-JP", "pt-BR", "zh-CN"]

    func testALanguageWithoutItsOwnCatalogReadsItsNeighbours() {
        for (asked, expected) in [
            ("fr-CA", "fr-FR"), ("en-GB", "en-US"), ("pt-PT", "pt-BR"), ("zh-Hans-CN", "zh-CN"), ("de-DE", "de-DE"),
        ] { XCTAssertEqual(NativeText.catalog(for: [asked], available: available), expected, asked) }
    }

    func testTheNextPreferredLanguageIsUsedBeforeEnglish() {
        XCTAssertEqual(NativeText.catalog(for: ["zh-Hant-TW", "ja-JP"], available: available), "ja-JP")
        XCTAssertEqual(NativeText.catalog(for: ["sv-SE", "de-CH"], available: available), "de-DE")
        XCTAssertEqual(NativeText.catalog(for: ["sv-SE"], available: available), "en-US")
    }

    func testEveryCatalogShipsWithTheApp() {
        XCTAssertEqual(NativeText.snooze(minutes: 10).contains("{{"), false)
        XCTAssertNotNil(Bundle.main.url(forResource: "third-party-notices", withExtension: "txt"))
        XCTAssertNotNil(Bundle.main.url(forResource: "native-text", withExtension: "json"))
    }
}
