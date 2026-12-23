/**
 * Settings > This device (`/settings/device`): the settings only a native host
 * has. Android shows its tones, vibration and shade prominence; the Windows and Linux tray
 * apps show their notification, startup and window settings
 * (`native/desktop-settings/`). A plain browser has none, so the index offers no
 * row for this page there (`deviceSettingsDescription`).
 */
import { useTranslation } from 'react-i18next'
import { Navigate } from 'react-router-dom'
import { tr } from '../../localization/i18n.js'
import { nativePlatform } from '../../native/alarmBridge.js'
import { DesktopSettings } from '../../native/desktop-settings/DesktopSettings.js'
import { AndroidSoundsCard } from './AndroidSoundsCard.js'
import { AndroidVibrationCard } from './AndroidVibrationCard.js'
import { AndroidShadeCard } from './AndroidShadeCard.js'
import { SettingsSubpage } from './SettingsSubpage.js'
import { SETTINGS_PATH } from './settingsRoutes.js'
import { deviceSettingsDescription } from './deviceSettings.js'

export function DeviceSettingsPage() {
  useTranslation()
  const description = deviceSettingsDescription()

  // A plain browser has no device settings (Help links here for the apps), so
  // send it to the index rather than show an empty page.
  if (!description) return <Navigate to={SETTINGS_PATH} replace />

  return (
    <SettingsSubpage title={tr('This device')} subtitle={description}>
      {nativePlatform() === 'android' && (
        <>
          <AndroidSoundsCard />
          <AndroidVibrationCard />
          <AndroidShadeCard />
        </>
      )}
      {/* Desktop host settings render only in the Windows and Linux apps. */}
      <DesktopSettings />
    </SettingsSubpage>
  )
}
