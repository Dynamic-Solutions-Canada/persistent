/**
 * The Repeat row's "every N" count: one small number field under Daily, Weekly,
 * Monthly and Yearly, so "every 3 months" costs no extra buttons (GitHub issue
 * #43). The unit beside the number follows the chosen kind and its plural.
 *
 * Every cycle counts from the start date, which the helper line says, because
 * that is the one thing a user cannot see from the field itself. The preview
 * line below the form names the first firing, which settles the details.
 */
import { useTranslation } from 'react-i18next'
import { tr } from '../../localization/i18n.js'
import FormControl from '@mui/joy/FormControl'
import FormLabel from '@mui/joy/FormLabel'
import FormHelperText from '@mui/joy/FormHelperText'
import Input from '@mui/joy/Input'
import { EVERY_MAX, type RepeatingKind } from '@persistent/shared'

/** The plural unit key per kind ("day" / "days" and so on, by count). */
const UNIT_KEYS: Record<RepeatingKind, string> = {
  daily: 'repeat-every.days',
  weekly: 'repeat-every.weeks',
  monthly: 'repeat-every.months',
  yearly: 'repeat-every.years',
}

export function RepeatEveryField({
  kind,
  value,
  count,
  onChange,
}: {
  kind: RepeatingKind
  /** The count as typed, so the field can be cleared while editing. */
  value: string
  /** The count that will be saved (at least 1), for the unit's plural. */
  count: number
  onChange: (value: string) => void
}) {
  useTranslation()

  return (
    <FormControl>
      <FormLabel>{tr('Repeat every')}</FormLabel>
      <Input
        type="number"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        // Show what will be saved once the user leaves the field: a blank or 0
        // becomes 1 and anything past the kind's cap becomes the cap.
        onBlur={() => onChange(String(count))}
        endDecorator={tr(UNIT_KEYS[kind], { count })}
        slotProps={{ input: { min: 1, max: EVERY_MAX[kind], step: 1 } }}
      />
      {(count > 1 || kind === 'yearly') && (
        <FormHelperText>
          {kind === 'yearly'
            ? tr("Repeats on the start date's month and day.")
            : tr('Counted from the start date.')}
        </FormHelperText>
      )}
    </FormControl>
  )
}
