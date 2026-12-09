/**
 * Reminder definitions stay shared; the settings that are about one person's own
 * device and hands belong to each participant: where the notification sits in
 * their shade, and whether their Done asks to be confirmed.
 */
import type { ShadeProminence } from '@persistent/shared'

/** The per-participant settings, as stored on a reminder (owner) or a share (recipient). */
export interface PersonalNotificationSettings {
  shadeProminence: ShadeProminence
  confirmDone: boolean
}

/**
 * Owners use their reminder's settings; recipients use their own grant's. A
 * recipient with no grant row at hand gets the defaults a new grant starts with:
 * the device's shade default and a confirmed Done.
 */
export function reminderForActor<
  T extends { userId: string } & PersonalNotificationSettings,
>(
  reminder: T,
  actorId: string,
  share: PersonalNotificationSettings | null | undefined,
): T {
  if (reminder.userId === actorId) return reminder
  return {
    ...reminder,
    shadeProminence: share?.shadeProminence ?? 'INHERIT',
    confirmDone: share?.confirmDone ?? true,
  }
}
