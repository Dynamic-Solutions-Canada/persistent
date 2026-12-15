/**
 * Schedule tab: the When toggle (fire now / never / on a real schedule), the
 * repeat kind with its "every N" count, and whichever fields that kind needs:
 * times of day, weekdays, days of the month, and the date range.
 */
import { useTranslation } from 'react-i18next'
import { tr } from '../../localization/i18n.js'
import Stack from '@mui/joy/Stack'
import FormControl from '@mui/joy/FormControl'
import FormLabel from '@mui/joy/FormLabel'
import FormHelperText from '@mui/joy/FormHelperText'
import Input from '@mui/joy/Input'
import Button from '@mui/joy/Button'
import Checkbox from '@mui/joy/Checkbox'
import IconButton from '@mui/joy/IconButton'
import {
  everyMaxFor,
  parseCivilDate,
  repeatingKinds,
  scheduleSkipWarning,
  type RepeatingKind,
  type ScheduleKind,
} from '@persistent/shared'
import { MonthlyDaysField } from './MonthlyDaysField.js'
import { RepeatEveryField } from './RepeatEveryField.js'
import { ChoiceButton, ChoiceRow } from '../../components/ChoiceRow.js'
import { buildSchedule, everyCount, type FormState } from './formState.js'
import { useSettings } from '../../settings/useSettings.js'
import { formatTimeOfDay, formatTimeZoneName } from '../../lib/datetime.js'
import { useAccountTimeZone } from '../../lib/accountTimeZone.js'

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** Repeat options offered once the user has chosen to schedule. The timeless
 *  kinds are answers to *whether* it fires, so they belong to the When toggle
 *  above. The legacy `interval` and `custom` kinds open as Daily and Weekly
 *  (`fromReminder`), so they are not offered either: each repeating kind takes
 *  an "every N" count instead (`RepeatEveryField`). */
const REPEAT_KINDS: readonly ScheduleKind[] = ['once', ...repeatingKinds]

const REPEAT_KIND_LABELS: Partial<Record<ScheduleKind, string>> = {
  once: 'No repeat',
  daily: 'Daily',
  weekly: 'Weekly',
  monthly: 'Monthly',
  yearly: 'Yearly',
}

export function ScheduleTab({
  form,
  set,
  onKindChange,
  isEditing,
  inAccountZone,
}: {
  form: FormState
  set: <K extends keyof FormState>(key: K, value: FormState[K]) => void
  onKindChange: (kind: ScheduleKind) => void
  isEditing: boolean
  /** Whether the times are this account's zone's, not an owner's or assignee's. */
  inAccountZone: boolean
}) {
  useTranslation()
  const { timeFormat } = useSettings()
  const accountZone = useAccountTimeZone()
  const isOnce = form.kind === 'once'
  const needsDays = form.kind === 'weekly' || form.kind === 'custom'
  const needsMonthDays = form.kind === 'monthly'
  const repeatsOnCount = everyMaxFor(form.kind) != null
  const canSkipWeekends = form.kind === 'daily'
  // Whether the chosen days will sometimes have nothing to fire on, judged on
  // the schedule that would be saved so it matches what the server will do.
  const skipWarning = scheduleSkipWarning(
    buildSchedule(form),
    parseCivilDate(form.startDate),
  )

  return (
    <Stack spacing={2}>
      {/* Shown when editing too: each is a saved state, so a reminder has to be
          able to show the one it is in and to move between them. Notes are their
          own thing with their own editor, so "never" is not offered here. */}
      <FormControl>
        <FormLabel>{tr('When')}</FormLabel>
        <ChoiceRow>
          <ChoiceButton
            selected={form.when === 'now'}
            onClick={() => set('when', 'now')}
          >
            {isEditing ? tr('No date or time') : tr('Remind me now')}
          </ChoiceButton>
          <ChoiceButton
            selected={form.when === 'scheduled'}
            onClick={() => set('when', 'scheduled')}
          >
            {tr('Schedule it')}
          </ChoiceButton>
        </ChoiceRow>
        <FormHelperText>
          {form.when === 'scheduled'
            ? tr('Pick when it notifies you and whether it repeats.')
            : isEditing
              ? tr(
                  'Has no date or time. It notified you once, when you created it.',
                )
              : tr('Notifies you as soon as you create it.')}
        </FormHelperText>
        {/* The times below are the account zone's, which this device does not
            share, so say whose clock they are on. */}
        {form.when === 'scheduled' &&
          inAccountZone &&
          accountZone.differsFromDevice &&
          accountZone.zone && (
            <FormHelperText>
              {tr('time-zone.editor-note', {
                zone: formatTimeZoneName(accountZone.zone),
              })}
            </FormHelperText>
          )}
      </FormControl>

      {form.when === 'scheduled' && (
        <>
          <FormControl>
            <FormLabel>{tr('Repeat')}</FormLabel>
            <ChoiceRow>
              {REPEAT_KINDS.map((k) => (
                <ChoiceButton
                  key={k}
                  selected={form.kind === k}
                  onClick={() => onKindChange(k)}
                >
                  {tr(REPEAT_KIND_LABELS[k] ?? '')}
                </ChoiceButton>
              ))}
            </ChoiceRow>
          </FormControl>

          {repeatsOnCount && (
            <RepeatEveryField
              kind={form.kind as RepeatingKind}
              value={form.every}
              count={everyCount(form)}
              onChange={(value) => set('every', value)}
            />
          )}

          {isOnce ? (
            <FormControl>
              <FormLabel>{tr('Time')}</FormLabel>
              <Input
                type="time"
                value={form.timesOfDay[0] ?? '08:00'}
                onChange={(e) => set('timesOfDay', [e.target.value])}
              />
            </FormControl>
          ) : (
            <FormControl>
              <FormLabel>{tr('Times of day')}</FormLabel>
              <Stack spacing={1}>
                {form.timesOfDay.map((time, index) => (
                  <Stack
                    key={index}
                    direction="row"
                    spacing={1}
                    alignItems="center"
                  >
                    <Input
                      type="time"
                      value={time}
                      onChange={(e) =>
                        set(
                          'timesOfDay',
                          form.timesOfDay.map((t, i) =>
                            i === index ? e.target.value : t,
                          ),
                        )
                      }
                      sx={{ flex: 1 }}
                    />
                    {form.timesOfDay.length > 1 && (
                      <IconButton
                        variant="outlined"
                        color="danger"
                        aria-label={tr('Remove {{v0}}', {
                          v0: formatTimeOfDay(time, timeFormat),
                        })}
                        onClick={() =>
                          set(
                            'timesOfDay',
                            form.timesOfDay.filter((_t, i) => i !== index),
                          )
                        }
                      >
                        ✕
                      </IconButton>
                    )}
                  </Stack>
                ))}
                <Button
                  variant="outlined"
                  size="sm"
                  onClick={() =>
                    set('timesOfDay', [...form.timesOfDay, '12:00'])
                  }
                >
                  {tr('Add time')}
                </Button>
              </Stack>
            </FormControl>
          )}

          {needsDays && (
            <FormControl>
              <FormLabel>{tr('Days of week')}</FormLabel>
              <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                {DAY_NAMES.map((name, day) => (
                  <Checkbox
                    key={day}
                    label={tr(name)}
                    checked={form.daysOfWeek.includes(day)}
                    onChange={(e) =>
                      set(
                        'daysOfWeek',
                        e.target.checked
                          ? [...form.daysOfWeek, day].sort((a, b) => a - b)
                          : form.daysOfWeek.filter((d) => d !== day),
                      )
                    }
                  />
                ))}
              </Stack>
            </FormControl>
          )}

          {needsMonthDays && (
            <MonthlyDaysField
              daysOfMonth={form.daysOfMonth}
              lastDayOfMonth={form.lastDayOfMonth}
              onChangeDays={(days) => set('daysOfMonth', days)}
              onChangeLastDay={(lastDay) => set('lastDayOfMonth', lastDay)}
              skipsSomeMonths={skipWarning === 'month-days'}
            />
          )}

          {canSkipWeekends && (
            <Checkbox
              label={tr('Skip weekends')}
              checked={form.skipWeekends}
              onChange={(e) => set('skipWeekends', e.target.checked)}
            />
          )}

          {isOnce ? (
            <FormControl>
              <FormLabel>{tr('Date')}</FormLabel>
              <Input
                type="date"
                value={form.startDate}
                onChange={(e) => set('startDate', e.target.value)}
              />
            </FormControl>
          ) : (
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
              <FormControl sx={{ flex: 1, minWidth: 0 }}>
                <FormLabel>{tr('Start date')}</FormLabel>
                <Input
                  type="date"
                  value={form.startDate}
                  onChange={(e) => set('startDate', e.target.value)}
                  sx={{ minWidth: 0 }}
                />
                {skipWarning === 'leap-day' && (
                  <FormHelperText>
                    {tr(
                      'February 29 only comes in leap years, so other years are skipped.',
                    )}
                  </FormHelperText>
                )}
              </FormControl>
              <FormControl sx={{ flex: 1, minWidth: 0 }}>
                <FormLabel>{tr('End date (optional)')}</FormLabel>
                <Input
                  type="date"
                  value={form.endDate}
                  onChange={(e) => set('endDate', e.target.value)}
                  sx={{ minWidth: 0 }}
                />
              </FormControl>
            </Stack>
          )}
        </>
      )}
    </Stack>
  )
}
