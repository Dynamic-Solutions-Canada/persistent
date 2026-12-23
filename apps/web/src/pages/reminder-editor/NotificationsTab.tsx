/**
 * Notifications tab: how hard the reminder nags (notification vs alarm), the
 * re-sound interval, which tones it uses, where it sits in the Android shade, and
 * whether this person's Done asks to be confirmed. Tones and shade are Android-only,
 * so the macOS and iOS apps leave them out; an edit there keeps their values. A reminder with no due date is
 * always a notification, so it is offered no Alarm choice.
 * All of it describes a firing, so a note (which never has one) gets an
 * explanation instead.
 */
import { useTranslation } from 'react-i18next'
import { tr } from '../../localization/i18n.js'
import Stack from '@mui/joy/Stack'
import Typography from '@mui/joy/Typography'
import FormControl from '@mui/joy/FormControl'
import FormLabel from '@mui/joy/FormLabel'
import Checkbox from '@mui/joy/Checkbox'
import { ChoiceButton, ChoiceRow } from '../../components/ChoiceRow.js'
import {
  persistenceLevels,
  shadeProminenceLevels,
  type PersistenceLevel,
  type ShadeProminence,
} from '@persistent/shared'
import { DurationField } from '../../components/DurationField.js'
import { nativePlatform } from '../../native/alarmBridge.js'
import { desktopPlatform } from '../../native/desktopBridge.js'
import { ReminderSoundsField } from './ReminderSoundsField.js'
import { effectivePersistence, type FormState } from './formState.js'

const PERSISTENCE_LABELS: Record<PersistenceLevel, string> = {
  PERSISTENT: 'Notification',
  ALARM: 'Alarm',
}

const SHADE_PROMINENCE_LABELS: Record<ShadeProminence, string> = {
  INHERIT: 'Use default',
  NORMAL: 'Normal',
  MINIMIZED: 'Minimized',
}

export function NotificationsTab({
  form,
  set,
  ownsDone,
}: {
  form: FormState
  set: <K extends keyof FormState>(key: K, value: FormState[K]) => void
  /**
   * The person editing is the one whose Done this form's `confirmDone` governs.
   * False while assigning to someone else, where the control is left out.
   */
  ownsDone: boolean
}) {
  useTranslation()
  const persistence = effectivePersistence(form)
  // Without a due date there is only one way to notify, so no choice is offered.
  const undated = form.when === 'now'
  return (
    <Stack spacing={2}>
      <FormControl>
        <FormLabel>{tr('How it notifies')}</FormLabel>
        {undated ? (
          <Typography level="body-sm">
            {tr(
              'A reminder with no due date nags as a notification. Give it a date and time to make it an alarm or escalate it.',
            )}
          </Typography>
        ) : (
          <ChoiceRow>
            {persistenceLevels.map((p) => (
              <ChoiceButton
                key={p}
                selected={form.persistence === p}
                onClick={() => set('persistence', p)}
              >
                {tr(PERSISTENCE_LABELS[p])}
              </ChoiceButton>
            ))}
          </ChoiceRow>
        )}
        <Typography level="body-xs" sx={{ mt: 0.5 }}>
          {persistence === 'ALARM'
            ? tr('Rings continuously until you tap Done.')
            : tr(
                'A notification that stays until done. Choose how often it re-sounds to nag you.',
              )}
        </Typography>
      </FormControl>

      {persistence === 'PERSISTENT' && (
        <FormControl>
          <FormLabel>{tr('Nag interval')}</FormLabel>
          <DurationField
            value={form.soundIntervalMinutes}
            onChange={(m) => set('soundIntervalMinutes', m)}
            extra={{ label: 'Once', value: 0 }}
          />
        </FormControl>
      )}

      {/* Tones and the shade are Android's; the Apple apps do not mention them. */}
      {desktopPlatform() !== 'macos' && nativePlatform() !== 'ios' && (
        <>
          <ReminderSoundsField form={form} set={set} />

          <FormControl>
            <FormLabel>{tr('Your shade prominence')}</FormLabel>
            <ChoiceRow>
              {shadeProminenceLevels.map((p) => (
                <ChoiceButton
                  key={p}
                  selected={form.shadeProminence === p}
                  onClick={() => set('shadeProminence', p)}
                >
                  {tr(SHADE_PROMINENCE_LABELS[p])}
                </ChoiceButton>
              ))}
            </ChoiceRow>
            <Typography level="body-xs" sx={{ mt: 0.5 }}>
              {tr('Only changes your notifications for this reminder.')}
            </Typography>
            <Typography level="body-xs" sx={{ mt: 0.5 }}>
              {form.shadeProminence === 'MINIMIZED'
                ? tr(
                    'Android only: tucks this reminder into the collapsed section at the bottom of the notification shade, with no pop-up banner. Visual only, it does not change the sound.',
                  )
                : form.shadeProminence === 'NORMAL'
                  ? tr(
                      'Android only: shows in the main notification shade and may pop up a banner. Visual only, it does not change the sound.',
                    )
                  : tr(
                      'Android only: follows your device default (Settings). Controls where the notification sits in the shade, not the sound.',
                    )}
            </Typography>
          </FormControl>
        </>
      )}

      {ownsDone && (
        <FormControl>
          <Checkbox
            label={tr('Confirm before marking done')}
            checked={form.confirmDone}
            onChange={(e) => set('confirmDone', e.target.checked)}
          />
          <Typography level="body-xs" sx={{ mt: 0.5 }}>
            {tr('Only changes your own Done for this reminder.')}
          </Typography>
          <Typography level="body-xs" sx={{ mt: 0.5 }}>
            {form.confirmDone
              ? tr(
                  "Done asks you to confirm first, so a stray tap can't clear this reminder.",
                )
              : tr(
                  'One tap on Done completes this reminder. A checklist with items left still asks first.',
                )}
          </Typography>
          <Typography level="body-xs" sx={{ mt: 0.5 }}>
            {tr('confirm-done.default-hint')}
          </Typography>
        </FormControl>
      )}
    </Stack>
  )
}
