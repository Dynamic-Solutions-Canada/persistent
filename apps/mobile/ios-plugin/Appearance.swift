import SwiftUI
import UIKit

/// The page's theme (`NativeAppearance` in packages/shared/src/appearance.ts), kept so the parts
/// iOS draws match it from the moment the app opens: the status bar, the space behind the page
/// and an alarm's colour.
struct Appearance: Codable, Equatable {
    struct Palette: Codable, Equatable { let background: String; let accent: String }
    let mode: String
    let light: Palette
    let dark: Palette

    private var style: UIUserInterfaceStyle {
        switch mode {
        case "light": .light
        case "dark": .dark
        default: .unspecified
        }
    }

    @MainActor
    func apply(to window: UIWindow, webView: UIView?) {
        window.overrideUserInterfaceStyle = style
        let background = UIColor { traits in
            UIColor(hex: traits.userInterfaceStyle == .dark ? dark.background : light.background)
        }
        window.backgroundColor = background
        webView?.backgroundColor = background
        webView?.isOpaque = false
    }

    /// AlarmKit takes one colour for both modes.
    static var alarmTint: Color {
        let saved = AlarmStore.shared.read(\.appearance)
        return Color(uiColor: UIColor(hex: (saved?.mode == "dark" ? saved?.dark : saved?.light)?.accent ?? "#2454a3"))
    }
}

extension UIColor {
    /// `#rrggbb`; anything else is the system background, which is always readable.
    fileprivate convenience init(hex: String) {
        guard hex.count == 7, hex.first == "#", let value = UInt32(hex.dropFirst(), radix: 16) else {
            self.init(cgColor: UIColor.systemBackground.cgColor)
            return
        }
        self.init(
            red: CGFloat(value >> 16 & 0xff) / 255, green: CGFloat(value >> 8 & 0xff) / 255,
            blue: CGFloat(value & 0xff) / 255, alpha: 1)
    }
}
