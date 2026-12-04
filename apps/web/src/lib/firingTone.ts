/**
 * How loudly a firing should present itself, and what to call its confirm action.
 *
 * Lives beside `occurrenceSchedule.ts` (which decides *whether* a firing is
 * honestly "Due") rather than in the chip component, so the list and the detail
 * view share one answer and neither drifts.
 */
import type { ColorPaletteProp, VariantProp } from '@mui/joy/styles'
import type { Occurrence, Reminder } from '@persistent/shared'
import {
  isOutsideReminderWindow,
  isUnscheduledFiring,
} from './occurrenceSchedule.js'
import { formatWhen, type TimeFormat } from './datetime.js'
import { tr } from '../localization/i18n.js'

export interface FiringTone {
  /** A firing the reminder's current schedule no longer covers. */
  orphaned: boolean
  /** Card color + variant: how loudly this firing should present itself. */
  color: ColorPaletteProp
  variant: VariantProp
  /** Label for the confirm action — "Clear" when there's nothing to have done. */
  doneLabel: 'Done' | 'Clear'
}

/**
 * How loudly a firing should present itself.
 *
 * Only an escalation is genuinely urgent, so only it gets a filled card. An
 * ordinary due reminder is outlined instead of a solid block of amber — it still
 * reads as needing attention without shouting, which matters when the whole point
 * of the app is that these stay on screen until confirmed. Firings with no
 * deadline behind them are quieter still.
 */
export function firingTone(
  reminder: Reminder,
  occurrence: Occurrence,
): FiringTone {
  const orphaned = isOutsideReminderWindow(reminder, occurrence)
  if (occurrence.status === 'ESCALATED') {
    return {
      orphaned,
      color: 'danger',
      variant: 'soft',
      doneLabel: orphaned ? 'Clear' : 'Done',
    }
  }
  if (orphaned)
    return {
      orphaned,
      color: 'neutral',
      variant: 'outlined',
      doneLabel: 'Clear',
    }
  if (isUnscheduledFiring(reminder)) {
    return {
      orphaned,
      color: 'neutral',
      variant: 'outlined',
      doneLabel: 'Done',
    }
  }
  return { orphaned, color: 'warning', variant: 'outlined', doneLabel: 'Done' }
}

/** What `firingWhenLabel` needs to know about a firing and its reminder. */
export interface FiringTime {
  /** When the firing was due (for an unscheduled reminder, when it went off). */
  scheduledFor: string
  /**
   * The reminder has no date or time: `isUnscheduledFiring` for an owned reminder,
   * or the share projection's `unscheduled` flag for a received one.
   */
  unscheduled: boolean
  /** When the reminder was created, or null when the view doesn't have it. */
  createdAt: string | null
}

/**
 * The time line shown under a firing in the list card and the owner's and
 * recipient's reading views, or null when there is nothing honest to show.
 *
 * A firing on a schedule shows the moment it was due. An unscheduled (`none`)
 * firing has no due time: it goes off when the reminder is saved, or when a dated
 * reminder is later switched to "No date or time", so its own time is neither a
 * deadline nor reliably the creation date. Those show when the reminder was
 * created instead, labelled so it cannot be misread as due. The label takes a
 * colon rather than a preposition because formatWhen's relative days ("Today,
 * 4:37 PM") read wrongly after "on" or "at".
 */
export function firingWhenLabel(
  firing: FiringTime,
  timeFormat: TimeFormat,
  timeZone?: string,
): string | null {
  if (!firing.unscheduled) {
    return formatWhen(firing.scheduledFor, timeFormat, timeZone)
  }
  if (!firing.createdAt) return null
  const when = formatWhen(firing.createdAt, timeFormat, timeZone)
  return tr('Created: {{when}}', { when })
}

/** Joy Card props for a firing inside a reading view. */
export interface ReadingFiringCard {
  color: ColorPaletteProp
  variant: VariantProp
  /** Extra styles; strips the card chrome when it stands alone. */
  sx?: { p: number; bgcolor: string; boxShadow: string; border: string }
}

/**
 * How a firing's card looks inside a reading dialog, where the dialog is already
 * the container.
 *
 * A lone firing (almost every reminder) gets no box of its own: an outline inside
 * the dialog only adds padding and a border too faint to read in dark mode. When
 * several firings are live they each get a clearly visible soft surface so they
 * read as separate. An escalation keeps its danger tint either way, since it is
 * the one firing that should shout (`firingTone`).
 *
 * @param tone The firing's tone from `firingTone`, or the recipient's equivalent.
 * @param alone True when this is the only live firing in the view.
 */
export function readingFiringCard(
  tone: Pick<FiringTone, 'color' | 'variant'>,
  alone: boolean,
): ReadingFiringCard {
  if (tone.color === 'danger') {
    return { color: tone.color, variant: tone.variant }
  }
  if (alone) {
    return {
      color: 'neutral',
      variant: 'plain',
      sx: { p: 0, bgcolor: 'transparent', boxShadow: 'none', border: 'none' },
    }
  }
  return { color: 'neutral', variant: 'soft' }
}
