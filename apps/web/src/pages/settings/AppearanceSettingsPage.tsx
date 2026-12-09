/**
 * Settings > Language and appearance (`/settings/appearance`): the interface
 * language and regional formats, then theme, doodle background and how much of a
 * reminder's details its card shows. All of these are device preferences
 * (`settings/useSettings.tsx`), not account settings.
 */
import { useTranslation } from 'react-i18next'
import Box from '@mui/joy/Box'
import Card from '@mui/joy/Card'
import FormControl from '@mui/joy/FormControl'
import FormLabel from '@mui/joy/FormLabel'
import Option from '@mui/joy/Option'
import Select from '@mui/joy/Select'
import Typography from '@mui/joy/Typography'
import { tr } from '../../localization/i18n.js'
import { LanguageSettingsCard } from '../../localization/LanguageSettingsCard.js'
import { useSettings, type CardDetails } from '../../settings/useSettings.js'
import {
  doodleColorOptions,
  type DoodleColorId,
} from '../../settings/doodleColors.js'
import { useAppTheme } from '../../settings/useAppTheme.js'
import { THEME_OPTIONS } from '../../settings/themes.js'
import { SettingsSubpage } from './SettingsSubpage.js'

export function AppearanceSettingsPage() {
  useTranslation()
  const {
    themeId,
    setThemeId,
    doodles,
    setDoodles,
    cardDetails,
    setCardDetails,
    doodleColor,
    setDoodleColor,
  } = useSettings()

  const theme = useAppTheme()
  const doodleColors = doodleColorOptions(theme)
  // Option names are translated here, as literal keys the catalog audit can see;
  // the dropdown below renders them as they are.
  const doodleBackgroundOptions = [
    ...doodleColors.slice(0, 1),
    { id: 'none' as const, name: tr('doodle.none'), color: null },
    ...doodleColors.slice(1),
  ]

  return (
    <SettingsSubpage
      title={tr('Language and appearance')}
      subtitle={tr('Language, formats, theme and lists')}
    >
      <LanguageSettingsCard />

      <Card variant="outlined">
        <Typography level="title-sm">{tr('Appearance')}</Typography>
        <FormControl>
          <FormLabel>{tr('Theme')}</FormLabel>
          <Select
            value={themeId}
            onChange={(_e, value) => value && setThemeId(value)}
          >
            {THEME_OPTIONS.map((t) => (
              <Option key={t.id} value={t.id}>
                {tr(t.name)}
              </Option>
            ))}
          </Select>
        </FormControl>
        <Typography level="body-xs">
          {tr(
            "Match system automatically follows your device's light or dark appearance.",
          )}
        </Typography>
        <FormControl>
          <FormLabel>{tr('Doodle background')}</FormLabel>
          <Select<DoodleColorId | 'none'>
            value={doodles ? doodleColor : 'none'}
            onChange={(_event, value) => {
              if (!value) return

              if (value === 'none') {
                setDoodles(false)
              } else {
                setDoodleColor(value)
                setDoodles(true)
              }
            }}
          >
            {doodleBackgroundOptions.map((option) => (
              <Option
                key={option.id}
                value={option.id}
                label={option.name}
                sx={{ gap: 1 }}
              >
                {option.color && (
                  <Box
                    aria-hidden="true"
                    sx={{
                      width: 14,
                      height: 14,
                      flexShrink: 0,
                      borderRadius: '50%',
                      bgcolor: option.color,
                      border: '1px solid',
                      borderColor: 'neutral.outlinedBorder',
                    }}
                  />
                )}
                {option.name}
              </Option>
            ))}
          </Select>
        </FormControl>
        <Typography level="body-xs">
          {tr(
            'Choose the doodle line color. Light themes use pale colors; darker themes use dark colors.',
          )}
        </Typography>
        <FormControl>
          <FormLabel>{tr('Details in lists')}</FormLabel>
          <Select<CardDetails>
            value={cardDetails}
            onChange={(_event, value) => value && setCardDetails(value)}
          >
            <Option value="full">{tr('Show in full')}</Option>
            <Option value="short">{tr('First 3 lines')}</Option>
            <Option value="hidden">{tr('Hide')}</Option>
          </Select>
        </FormControl>
        <Typography level="body-xs">
          {tr(
            "How much of each reminder's details its card shows. Opening a reminder always shows everything.",
          )}
        </Typography>
      </Card>
    </SettingsSubpage>
  )
}
