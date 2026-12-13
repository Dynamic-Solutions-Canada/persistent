/**
 * "Continue with Apple": Sign in with Apple JS in its popup mode. Apple's script opens
 * appleid.apple.com in a popup and resolves with the identity token, the one-time code
 * and, on the very first sign-in only, the person's name; all three go to
 * useAuth().loginWithApple. The iOS app shows the system's own sheet instead, which returns
 * the same three. Shown only when the server reports Apple's settings, and
 * only where a popup can reach Apple (`auth/appleSignInAvailable.ts`).
 */
import { useTranslation } from 'react-i18next'
import { tr } from '../localization/i18n.js'
import { useState } from 'react'
import Button from '@mui/joy/Button'
import AppleIcon from '@mui/icons-material/Apple'
import { extractErrorMessage } from '../localization/errorMessage.js'
import { useSettings } from '../settings/useSettings.js'
import { useAuth } from '../auth/useAuth.js'
import { AppleSignInNative, nativePlatform } from '../native/alarmBridge.js'

interface AppleSignInResponse {
  authorization: { id_token: string; code?: string }
  user?: { name?: { firstName?: string; lastName?: string } }
}

interface AppleIdAuth {
  auth: {
    init: (config: {
      clientId: string
      scope: string
      redirectURI: string
      usePopup: boolean
    }) => void
    signIn: () => Promise<AppleSignInResponse>
  }
}

/** Apple's script path names its language as language_REGION. */
function appleLocale(locale: string): string {
  const regions: Record<string, string> = {
    'de-DE': 'de_DE',
    'es-ES': 'es_ES',
    'fr-FR': 'fr_FR',
    'ja-JP': 'ja_JP',
    'pt-BR': 'pt_BR',
    'zh-CN': 'zh_CN',
  }
  return regions[locale] ?? 'en_US'
}

let loading: { language: string; script: Promise<AppleIdAuth> } | null = null

/** Load Apple's script once per language; a failed load can be retried. */
function loadAppleScript(language: string): Promise<AppleIdAuth> {
  if (loading?.language === language) return loading.script
  document
    .querySelectorAll('script[data-persistent-apple]')
    .forEach((script) => script.remove())
  const script = new Promise<AppleIdAuth>((resolve, reject) => {
    const element = document.createElement('script')
    element.dataset.persistentApple = 'true'
    element.src = `https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/${language}/appleid.auth.js`
    element.async = true
    element.onload = () => {
      const apple = (window as unknown as { AppleID?: AppleIdAuth }).AppleID
      if (apple?.auth) resolve(apple)
      else reject(new Error(tr('Apple sign-in failed to load.')))
    }
    element.onerror = () =>
      reject(new Error(tr('Apple sign-in failed to load.')))
    document.head.appendChild(element)
  })
  loading = { language, script }
  void script.catch(() => {
    if (loading?.script === script) loading = null
  })
  return script
}

/** Apple's script rejects with `{ error: '<code>' }`; the iOS app's plugin with `{ code }`. */
function appleErrorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null
  if ('error' in error) return String(error.error)
  if (
    'code' in error &&
    (error.code === 'CANCELLED' || error.code === 'FAILED')
  )
    return error.code
  return null
}

/** A closed popup or sheet is the person changing their mind, not a failure. */
const CANCELLED = [
  'popup_closed_by_user',
  'user_cancelled_authorize',
  'CANCELLED',
]

export function AppleSignInButton({
  serviceId,
  redirectUri,
  onError,
}: {
  serviceId: string
  redirectUri: string
  onError: (message: string) => void
}) {
  useTranslation()
  const { loginWithApple } = useAuth()
  const { locale } = useSettings()
  const [busy, setBusy] = useState(false)

  async function signIn() {
    setBusy(true)
    try {
      if (nativePlatform() === 'ios') {
        await loginWithApple(await AppleSignInNative.signIn())
        return
      }
      const apple = await loadAppleScript(appleLocale(locale))
      apple.auth.init({
        clientId: serviceId,
        scope: 'name email',
        redirectURI: redirectUri,
        usePopup: true,
      })
      const result = await apple.auth.signIn()
      await loginWithApple({
        idToken: result.authorization.id_token,
        ...(result.authorization.code
          ? { code: result.authorization.code }
          : {}),
        ...(result.user?.name?.firstName
          ? { givenName: result.user.name.firstName }
          : {}),
        ...(result.user?.name?.lastName
          ? { familyName: result.user.name.lastName }
          : {}),
      })
    } catch (error) {
      const code = appleErrorCode(error)
      if (code && CANCELLED.includes(code)) return
      // Apple's own codes (a blocked popup, say) are not wording for people.
      onError(
        code
          ? tr("Couldn't sign in with Apple.")
          : extractErrorMessage(error, tr("Couldn't sign in with Apple.")),
      )
    } finally {
      setBusy(false)
    }
  }

  // Apple's guidelines: a solid black or white button with the Apple logo, never tinted.
  return (
    <Button
      fullWidth
      loading={busy}
      startDecorator={<AppleIcon />}
      onClick={() => void signIn()}
      sx={(theme) => ({
        bgcolor: '#000',
        color: '#fff',
        '&:hover': { bgcolor: '#1d1d1f' },
        [theme.getColorSchemeSelector('dark')]: {
          bgcolor: '#fff',
          color: '#000',
          '&:hover': { bgcolor: '#e8e8ed' },
        },
      })}
    >
      {tr('Continue with Apple')}
    </Button>
  )
}
