/**
 * The Android app's device tones: notification, nag and alarm sounds. Tones are
 * chosen on the device that plays them, so only the Android app shows this card;
 * a single reminder can still override them on its Notifications tab.
 */
import { useTranslation } from 'react-i18next'
import Card from '@mui/joy/Card'
import Stack from '@mui/joy/Stack'
import Typography from '@mui/joy/Typography'
import { tr } from '../../localization/i18n.js'
import { useSettings, type SoundChoice } from '../../settings/useSettings.js'
import { SoundPickerRow } from '../../components/SoundPickerRow.js'
import { pickSound } from '../../native/alarmBridge.js'
import { mirrorSyncConfig } from '../../native/nativeSync.js'

export function AndroidSoundsCard() {
  useTranslation()
  const {
    alarmSound,
    notificationSound,
    nagSound,
    setAlarmSound,
    setNotificationSound,
    setNagSound,
  } = useSettings()

  /**
   * Open the system tone picker and save the pick. A cancelled picker changes
   * nothing.
   */
  async function chooseSound(
    type: 'alarm' | 'notification',
    current: SoundChoice,
    apply: (s: SoundChoice) => void,
  ) {
    const picked = await pickSound(type, current.uri)
    if (!picked) return
    apply(picked)
    // Push it to native now rather than at the next resync, so a tone chosen and
    // immediately tested is the one that rings.
    void mirrorSyncConfig().catch(() => {})
  }

  return (
    <Card variant="outlined">
      <Typography level="title-sm">{tr('Sounds')}</Typography>
      <Stack spacing={1.5}>
        <SoundPickerRow
          label={tr('Notification sound')}
          value={
            notificationSound.uri ? notificationSound.title : tr('Default')
          }
          onChoose={() =>
            void chooseSound(
              'notification',
              notificationSound,
              setNotificationSound,
            )
          }
        />
        <SoundPickerRow
          label={tr('Nag sound')}
          value={
            nagSound.uri
              ? nagSound.title
              : tr('Same as notification ({{title}})', {
                  title: notificationSound.uri
                    ? notificationSound.title
                    : tr('Default'),
                })
          }
          onChoose={() =>
            void chooseSound('notification', nagSound, setNagSound)
          }
        />
        <Typography level="body-xs">
          {tr(
            "The notification sound plays the first time a reminder notifies you; the nag sound plays on each repeat after that, for reminders with a nag interval set. Alarms ring one continuous tone, so this doesn't apply to them.",
          )}
        </Typography>
        <SoundPickerRow
          label={tr('Alarm sound')}
          value={alarmSound.uri ? alarmSound.title : tr('Default')}
          onChoose={() => void chooseSound('alarm', alarmSound, setAlarmSound)}
        />
        <Typography level="body-xs">
          {tr(
            "These are this device's tones. A single reminder can override them on its Notifications tab.",
          )}
        </Typography>
      </Stack>
    </Card>
  )
}
