/** Lossless FCM presentation metadata: one copy of literal content for old and new Android hosts. */
import {
  catalogFor,
  message,
  normalizeLocaleOverride,
  type PushPayload,
} from '@persistent/shared'

/**
 * Serialize one device's data payload. Escalation ranges use JS/Kotlin UTF-16
 * indexes, so astral characters and translation-like user content round-trip.
 * This does not change the existing policy for independently oversized messages.
 *
 * @param accountId the account the push is for. A phone signed in to another account,
 *   or signed out, ignores a push that would show something (`PushAccountGate`). It
 *   counts toward FCM's size limit like every other field. Every FCM send passes it;
 *   only the APNs alert, which reuses just the localized title and body, leaves it out.
 */
export function fcmData(
  payload: PushPayload,
  deviceLocale: unknown,
  accountId?: string,
): Record<string, string> {
  const locale = normalizeLocaleOverride(deviceLocale) ?? 'en-US'
  const { baseBody, bodyRange: _range, ...legacy } = payload
  const localized = { ...legacy, locale, accountId } as PushPayload

  if (payload.type === 'escalate') {
    const literal = baseBody ?? payload.body ?? ''
    const template =
      catalogFor(locale)['{{body}} (escalated)'] ?? '{{body}} (escalated)'
    const marker = '{{body}}'
    const start = template.indexOf(marker)
    // Bundled catalog tests enforce exactly one placeholder. Reject a broken
    // package rather than attach a range that could reinterpret literal content.
    if (start < 0 || template.indexOf(marker, start + marker.length) >= 0) {
      throw new Error('Invalid bundled escalation template')
    }
    localized.body = literal
      ? template.slice(0, start) +
        literal +
        template.slice(start + marker.length)
      : message(locale, 'Escalated')
    localized.bodyRange = literal ? `${start}:${literal.length}` : '0:0'
  }

  if (payload.type === 'request') {
    // Built here, in this device's language, so the Android host only displays
    // it. The body is the reminder's own title, which is never translated.
    const key =
      payload.requestKind === 'assignment'
        ? 'push.request.assignment'
        : payload.requestNote
          ? 'push.request.share-note'
          : 'push.request.share'
    localized.title = message(locale, key, { from: payload.fromName ?? '' })
    localized.body = payload.reminderTitle ?? ''
    delete localized.fromName
    delete localized.reminderTitle
    delete localized.requestNote
  }

  return Object.fromEntries(
    Object.entries(localized)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([key, value]) => [key, String(value)]),
  )
}
