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

/**
 * A firing whose reminder is an Alarm, due and not snoozed: its device is ringing
 * now. An escalation rings too, but already says so with its own Escalated status.
 */
export function isRingingAlarm(
  reminder: Pick<Reminder, 'persistence'>,
  occurrence: Pick<Occurrence, 'status'>,
): boolean {
  return reminder.persistence === 'ALARM' && occurrence.status === 'FIRED'
}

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
 * Only a ringing firing, an escalation or an Alarm reminder that is due, is
 * genuinely urgent, so only it gets a filled card: it is the one making noise. An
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
  if (
    occurrence.status === 'ESCALATED' ||
    (!orphaned && isRingingAlarm(reminder, occurrence))
  ) {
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
  /** When the firing was due. */
  scheduledFor: string
  /** The reminder has no date or time (`isUnscheduledFiring`). */
  unscheduled: boolean
}

/**
 * The time line shown under a firing in the list card and the reading view.
 *
 * A firing on a schedule shows the moment it was due. An unscheduled (`none`)
 * firing has no due time: it goes off when the reminder is saved, so any time
 * shown for it would read as a deadline it never had. It says so instead, which
 * also keeps its row from looking empty next to Snooze and Done.
 */
export function firingWhenLabel(
  firing: FiringTime,
  timeFormat: TimeFormat,
  timeZone?: string,
): string {
  if (firing.unscheduled) return tr('No due date')
  return formatWhen(firing.scheduledFor, timeFormat, timeZone)
}

/** Joy Card props for a firing inside a reading view. */
export interface ReadingFiringCard {
  color: ColorPaletteProp
  variant: VariantProp
}

/**
 * How a firing's card looks inside a reading dialog: always a visible soft
 * surface, so one firing and several look the same and each reads as the thing
 * Snooze and Done act on. (An outline alone was too faint to see in dark mode.)
 * An escalation keeps its danger tint, since it is the one firing that should
 * shout (`firingTone`).
 *
 * @param tone The firing's tone from `firingTone`.
 */
export function readingFiringCard(
  tone: Pick<FiringTone, 'color' | 'variant'>,
): ReadingFiringCard {
  if (tone.color === 'danger') {
    return { color: tone.color, variant: tone.variant }
  }
  return { color: 'neutral', variant: 'soft' }
}
