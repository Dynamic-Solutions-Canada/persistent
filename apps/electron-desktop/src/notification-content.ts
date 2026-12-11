/**
 * What a reminder notification says and which buttons it offers, shared by every
 * platform's notification service so Linux and macOS never drift apart. Action ids
 * are the ones `NotificationEngine.action` reads; the body tap is always `default`
 * and is not a button.
 */
import { nativeText } from './localization.js'
import type { PresentedAlarm } from './projection.js'

export interface NotificationButton {
  action: 'snooze' | 'done' | 'silence' | 'cancel' | 'confirm'
  label: string
}

/** Buttons in display order. Confirming shows only the second step of two-step Done. */
export function notificationButtons(
  alarm: PresentedAlarm,
  confirming: boolean,
): NotificationButton[] {
  if (confirming)
    return [
      { action: 'cancel', label: nativeText('Not yet') },
      { action: 'confirm', label: nativeText('Confirm done') },
    ]
  return [
    { action: 'snooze', label: nativeText('Snooze') },
    { action: 'done', label: nativeText('Done') },
    ...(alarm.canSilence
      ? [{ action: 'silence' as const, label: nativeText('De-escalate') }]
      : []),
  ]
}

/** Plain body text. A service that renders markup escapes it itself. */
export function notificationBody(
  alarm: PresentedAlarm,
  confirming: boolean,
): string {
  if (confirming) return nativeText('Mark this done?')
  if (alarm.bodyTemplate !== 'escalated') return alarm.body
  return alarm.baseBody
    ? nativeText('{{body}} (escalated)', { body: alarm.baseBody })
    : nativeText('Escalated')
}
