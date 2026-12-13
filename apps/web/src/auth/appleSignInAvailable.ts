/**
 * Whether this surface can complete Sign in with Apple: the browser and the macOS and
 * Linux apps through Apple's popup, the iOS app through the system sheet. The Android app
 * has no popup flow, and the Windows app's flyout policy allows only Google's sign-in origin.
 */
import { nativePlatform } from '../native/alarmBridge.js'
import { desktopPlatform } from '../native/desktopBridge.js'

export function canOfferAppleSignIn(): boolean {
  return nativePlatform() !== 'android' && desktopPlatform() !== 'windows'
}
