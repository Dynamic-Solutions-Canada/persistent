/**
 * Platform-specific wording for the desktop hosts' settings and help surfaces.
 *
 * Each string is a literal `tr()` key so the catalog checks can see it; callers pass
 * the host's reported platform and never build these names themselves.
 */
import type { DesktopPlatform } from '@persistent/shared'
import { tr } from '../localization/i18n.js'

/** Heading for the host's notification settings and help section. */
export function desktopNotificationsTitle(platform: DesktopPlatform): string {
  if (platform === 'macos') return tr('macOS notifications')
  if (platform === 'linux') return tr('Linux notifications')
  return tr('Windows notifications')
}

/** Heading for the host's own app settings card. */
export function desktopAppTitle(platform: DesktopPlatform): string {
  if (platform === 'macos') return tr('macOS app')
  if (platform === 'linux') return tr('Linux app')
  return tr('Windows app')
}

/** The operating system's proper name, which is not translated. */
export function desktopSystemName(platform: DesktopPlatform): string {
  if (platform === 'macos') return 'macOS'
  if (platform === 'linux') return 'Linux'
  return 'Windows'
}

/** Which sound Alarm reminders loop: Windows uses its system alarm, Electron its own. */
export function desktopAlarmSound(platform: DesktopPlatform): string {
  if (platform === 'windows') return tr('the Windows alarm sound')
  return tr('the app alarm sound')
}

/**
 * What the operating system, rather than Persistent, controls about notifications.
 * Windows has no note; its behaviour is described by the shared paragraph. macOS
 * gets one once its notification behaviour has been observed on a real Mac.
 */
export function desktopNotificationNote(
  platform: DesktopPlatform,
): string | null {
  if (platform === 'linux') {
    return tr(
      "Your desktop controls notification layout, sounds and Do Not Disturb. GNOME needs AppIndicator support for the tray icon. Snooze opens the app's full picker.",
    )
  }
  return null
}
