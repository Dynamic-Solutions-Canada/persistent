import {
  formatMedications,
  reminderBodyText,
  type Reminder,
} from '@persistent/shared'
import type { CardDetails } from '../settings/useSettings.js'

/** Fields shared by current reminders and the compact snapshot held in History. */
export type ReminderPreviewSource = Pick<
  Reminder,
  'title' | 'type' | 'details' | 'typeData'
> & {
  hideCheckedItems?: boolean
}

/** Keep a checklist's item text out of the prose shown beside its visual rows. */
export function reminderPreviewBody(reminder: ReminderPreviewSource): string {
  return reminder.type === 'TODO'
    ? (reminder.details ?? '')
    : reminderBodyText(reminder)
}

/** One block of text under a card's title, and whether the Details setting may cut it. */
export interface CardBodyBlock {
  text: string
  /** Cut to the setting's line limit: only the person's own Details text is. */
  clamped: boolean
}

/**
 * The text under a card's title for the device's Details in lists setting (#41).
 *
 * In full, it is the card's usual body. Cut short or hidden, only the Details text
 * the person wrote is affected: a medication's medicines and doses are what the
 * reminder is for, so they always show, on a line of their own above the details.
 */
export function cardBodyBlocks(
  reminder: ReminderPreviewSource,
  mode: CardDetails,
): CardBodyBlock[] {
  if (mode === 'full') {
    const body = reminderPreviewBody(reminder)
    return body ? [{ text: body, clamped: false }] : []
  }

  const blocks: CardBodyBlock[] = []
  const medicines =
    reminder.type === 'MEDICATION' ? formatMedications(reminder.typeData) : ''
  if (medicines) blocks.push({ text: medicines, clamped: false })
  if (mode === 'short' && reminder.details) {
    blocks.push({ text: reminder.details, clamped: true })
  }
  return blocks
}
