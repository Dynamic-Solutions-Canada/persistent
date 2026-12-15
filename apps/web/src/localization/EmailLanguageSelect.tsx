/** Explicit account email language, separate from the device's interface language. */
import { useTranslation } from 'react-i18next'
import FormControl from '@mui/joy/FormControl'
import FormLabel from '@mui/joy/FormLabel'
import FormHelperText from '@mui/joy/FormHelperText'
import Select from '@mui/joy/Select'
import Option from '@mui/joy/Option'
import { localeNames, supportedLocales } from '@persistent/shared'
import { useAuth } from '../auth/useAuth.js'
import { useSaveAccountPreferences } from '../data/accountPreferences.js'
import { tr } from './i18n.js'

export function EmailLanguageSelect() {
  useTranslation()
  const { user, offline } = useAuth()
  const { busy, save } = useSaveAccountPreferences()
  return (
    <FormControl>
      <FormLabel>{tr('Email language')}</FormLabel>
      <Select
        value={user?.emailLanguage ?? 'en-US'}
        disabled={offline || busy}
        onChange={(_event, emailLanguage) => {
          if (!emailLanguage) return
          void save({ emailLanguage }, tr('Could not save email language.'))
        }}
      >
        {supportedLocales.map((locale) => (
          <Option key={locale} value={locale}>
            {localeNames[locale]}
          </Option>
        ))}
      </Select>
      <FormHelperText>
        {tr(
          'Used for emails sent to your account. Invitation and escalation contacts use their own email language, or English if unknown.',
        )}
      </FormHelperText>
    </FormControl>
  )
}
