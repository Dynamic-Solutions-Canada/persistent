import { tr } from '../localization/i18n.js'
import { getLocale, getFormattingLocale } from '../localization/localeState.js'
/** Small display formatters for enum-ish values surfaced in the UI. */
import type { ReminderType } from '@persistent/shared'

const REMINDER_TYPE_LABELS: Record<ReminderType, string> = {
  NONE: 'Reminder',
  // Not "Todo": the thing that distinguishes this type is the checklist, and the
  // label has to read as one in the picker and in the icon's aria-label alike.
  TODO: 'Checklist',
  MEDICATION: 'Medication',
}

/**
 * The user-facing name of a reminder type, for pickers, icons and copy.
 *
 * A value from outside the enum falls back to the raw value, and a *missing* one
 * to the generic label — an older persisted cache carries no `type` at all
 * (it predates the rename from `category`), so the absent case is the one that
 * actually happens.
 */
/**
 * A note's type in the note editor: a plain note is "Text", since "Reminder"
 * would claim it notifies. A checklist is the same either way.
 */
export function noteTypeLabel(type: ReminderType): string {
  return type === 'NONE' ? tr('Text') : reminderTypeLabel(type)
}

export function reminderTypeLabel(type: ReminderType): string {
  if (!type) return tr(REMINDER_TYPE_LABELS.NONE)
  const label = (REMINDER_TYPE_LABELS as Record<string, string | undefined>)[
    type
  ]
  return label ? tr(label) : titleCase(type)
}

/** "MEDICATION" -> "Medication", "NONE" -> "None". */
export function titleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1).toLowerCase()
}

/** 1 -> "1st", 2 -> "2nd", 11 -> "11th", 22 -> "22nd". For days of the month. */
export function ordinal(value: number): string {
  if (!getLocale().startsWith('en')) {
    return tr(value === 1 ? 'ordinal.first' : 'ordinal.day', {
      number: formatNumber(value),
    })
  }
  // 11/12/13 take "th" despite ending in 1/2/3, so the teens are checked first.
  const teen = value % 100
  if (teen >= 11 && teen <= 13) return `${value}th`
  const suffix = { 1: 'st', 2: 'nd', 3: 'rd' }[value % 10] ?? 'th'
  return `${value}${suffix}`
}

/** ["1st"] -> "1st"; ["1st","15th"] -> "1st and 15th"; three or more -> "a, b and c". */
export function joinList(parts: string[]): string {
  if (!getLocale().startsWith('en'))
    return new Intl.ListFormat(getLocale(), {
      style: 'long',
      type: 'conjunction',
    }).format(parts)
  if (parts.length <= 1) return parts[0] ?? ''
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}

/** Format display numbers without changing numeric input values or serialized quantities. */
export function formatNumber(
  value: number,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(getFormattingLocale(), options).format(value)
}
