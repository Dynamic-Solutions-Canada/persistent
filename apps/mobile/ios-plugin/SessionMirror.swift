import Foundation
import Security
import WebKit

/// The page's session for `AlarmSync`. The web view owns it, but its cookie store reads as empty
/// when iOS launches the app in the background for an alert's button, so a copy is kept in the
/// Keychain: on this device only, readable after the first unlock, and gone on sign-out.
enum SessionMirror {
    private static let cookieName = "persistent_auth"
    private static let item: [CFString: Any] = [
        kSecClass: kSecClassGenericPassword,
        kSecAttrService: "ca.dynamicsolutions.persistent.session",
    ]

    /// A `Cookie` header for `base`, or nil while nobody is signed in there.
    @Sendable static func cookie(for base: URL) async -> String? {
        if let live = await live(for: base) { return live }
        var query = item
        query[kSecAttrAccount] = base.absoluteString
        query[kSecReturnData] = true
        var found: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &found)
        if status != errSecSuccess { AlarmLog.info("No saved session (\(status))") }
        return (found as? Data).flatMap { String(data: $0, encoding: .utf8) }
    }

    /// Copy the page's current session. Call while the page is running and signed in.
    static func save(for base: URL) async {
        guard let cookie = await live(for: base) else { return }
        let entry = item.merging([kSecAttrAccount: base.absoluteString]) { $1 }
        let saved: [CFString: Any] = [
            kSecValueData: Data(cookie.utf8),
            kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        // The page can ask twice at once, so the entry may appear between these two calls.
        var status = SecItemUpdate(entry as CFDictionary, saved as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(entry.merging(saved) { $1 } as CFDictionary, nil)
        }
        if status != errSecSuccess, status != errSecDuplicateItem {
            AlarmLog.error("The session could not be saved (\(status))")
        }
    }

    static func clear() { SecItemDelete(item as CFDictionary) }

    private static func live(for base: URL) async -> String? {
        let cookies = await WKWebsiteDataStore.default().httpCookieStore.allCookies()
        return cookies.first { $0.name == cookieName && $0.domain == base.host() }
            .map { "\($0.name)=\($0.value)" }
    }
}
