/**
 * Whether this surface can complete Sign in with Apple's popup: the browser and the macOS
 * and Linux apps can. The Android app has no popup flow, and the Windows app's flyout
 * policy allows only Google's sign-in origin.
 */
import { isNative } from '../native/alarmBridge.js'
import { desktopPlatform } from '../native/desktopBridge.js'

export function canOfferAppleSignIn(): boolean {
  return !isNative() && desktopPlatform() !== 'windows'
}
