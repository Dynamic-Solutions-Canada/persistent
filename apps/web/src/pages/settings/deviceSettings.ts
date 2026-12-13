/** Which device settings this host has, shared by the Settings index and This device. */
import { tr } from '../../localization/i18n.js'
import { nativePlatform } from '../../native/alarmBridge.js'
import { desktopPlatform } from '../../native/desktopBridge.js'

/**
 * What this host's device page holds, for its index row and heading, or null
 * when the host has no device settings (a plain browser, or the iOS app,
 * whose sounds and permissions live in iOS Settings).
 */
export function deviceSettingsDescription(): string | null {
  if (nativePlatform() === 'android') return tr('Sounds and notification shade')
  if (desktopPlatform()) return tr('Notifications, startup and window')
  return null
}
