/**
 * The account's time zone (`User.timeZone`), a card on Settings > Account.
 *
 * Every schedule the account owns is clock time in this zone, and every device
 * rings at those clock times in it, wherever the device itself is. Changing it
 * keeps each reminder at the same clock time in the new zone; the server also
 * moves the firings already waiting (`apps/api/src/lib/account-time-zone.ts`).
 * Signing in never changes it: this is the only place it moves. A device whose
 * clock differs is told so here, and can move the account to its zone in one tap.
 */
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import Autocomplete from '@mui/joy/Autocomplete'
import Button from '@mui/joy/Button'
import FormControl from '@mui/joy/FormControl'
import FormHelperText from '@mui/joy/FormHelperText'
import Stack from '@mui/joy/Stack'
import Typography from '@mui/joy/Typography'
import { useAuth } from '../auth/useAuth.js'
import { useSaveAccountPreferences } from '../data/accountPreferences.js'
import { useAccountTimeZone } from '../lib/accountTimeZone.js'
import { formatTimeZoneName } from '../lib/datetime.js'
import { deviceTimeZone } from '../lib/zonedTime.js'
import { getFormattingLocale } from '../localization/localeState.js'
import { tr } from '../localization/i18n.js'

interface ZoneOption {
  id: string
  label: string
}

/**
 * Every zone to offer, labelled for people in `locale` and sorted by label.
 * The account's current zone and this device's are always included, even when
 * the runtime's own list leaves them out (it can omit "UTC" or list an alias).
 */
function zoneOptions(
  current: string | undefined,
  locale: string,
): ZoneOption[] {
  const ids = new Set(
    typeof Intl.supportedValuesOf === 'function'
      ? Intl.supportedValuesOf('timeZone')
      : [],
  )
  ids.add(deviceTimeZone())
  if (current) ids.add(current)

  return [...ids]
    .map((id) => ({ id, label: formatTimeZoneName(id, locale) }))
    .sort((left, right) => left.label.localeCompare(right.label))
}

/** Show the account's time zone and change it; a choice saves at once. */
export function TimeZoneSection() {
  useTranslation()
  const { offline } = useAuth()
  const { zone: current, differsFromDevice } = useAccountTimeZone()
  const { busy, save } = useSaveAccountPreferences()
  const formattingLocale = getFormattingLocale()
  const deviceZone = deviceTimeZone()

  // Several hundred zones, each named through Intl: build them once per
  // language rather than on every render.
  const options = useMemo(
    () => zoneOptions(current, formattingLocale),
    [current, formattingLocale],
  )
  const selected = options.find((option) => option.id === current)
  // Only before the profile loads: the current zone is always among the options.
  if (!selected) return null

  /** Move the account to `timeZone`, unless it is already there. */
  function choose(timeZone: string): void {
    if (timeZone === current) return
    void save({ timeZone }, tr('time-zone.save-failed'))
  }

  return (
    <Stack spacing={1.5}>
      <Typography level="title-sm">{tr('time-zone.title')}</Typography>
      <FormControl>
        <Autocomplete
          options={options}
          value={selected}
          disabled={offline || busy}
          disableClearable
          autoHighlight
          slotProps={{ input: { 'aria-label': tr('time-zone.title') } }}
          getOptionLabel={(option) => option.label}
          isOptionEqualToValue={(option, value) => option.id === value.id}
          onChange={(_event, option) => choose(option.id)}
        />
        <FormHelperText>{tr('time-zone.help')}</FormHelperText>
      </FormControl>
      {differsFromDevice && (
        <>
          <Typography level="body-sm">
            {tr('time-zone.device-differs', {
              zone: formatTimeZoneName(deviceZone),
            })}
          </Typography>
          <Button
            variant="soft"
            color="neutral"
            disabled={offline}
            loading={busy}
            onClick={() => choose(deviceZone)}
            sx={{ alignSelf: 'flex-start' }}
          >
            {tr('time-zone.use-device')}
          </Button>
        </>
      )}
    </Stack>
  )
}
