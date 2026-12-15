/** Schedule controls apply to future firings, never to notes or completed obligations. */
import { nextFire } from '../../lib/schedule-preview.js'
import type { Reminder } from '@persistent/shared'
import { fromReminder, previewInput, type FormState } from './formState.js'

/**
 * Whether the form still holds an existing one-time reminder's schedule that has
 * already fired. `timeZone` is the account's, which the schedule is written in.
 */
export function hasConsumedOneTimeSchedule(
  form: FormState,
  existing?: Reminder,
  now = new Date(),
  timeZone?: string,
): boolean {
  return Boolean(
    form.when === 'scheduled' &&
    form.kind === 'once' &&
    existing?.lastOccurrence &&
    existing.lastOccurrence.status !== 'PENDING' &&
    nextFire(previewInput(form), now, timeZone) === null &&
    JSON.stringify(previewInput(form)) ===
      JSON.stringify(previewInput(fromReminder(existing))),
  )
}

/** Whether the editor offers its Schedule enabled switch for this form. */
export function showScheduleEnabled(
  form: FormState,
  existing?: Reminder,
  now = new Date(),
  timeZone?: string,
): boolean {
  return (
    form.when === 'scheduled' &&
    !hasConsumedOneTimeSchedule(form, existing, now, timeZone)
  )
}
