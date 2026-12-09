/**
 * Settings > About (`/settings/about`): the About card (BRAND-8), with help,
 * privacy, support and the account-deletion page, then Reset this device.
 */
import { useTranslation } from 'react-i18next'
import { tr } from '../../localization/i18n.js'
import { AboutCard } from '../../components/AboutCard.js'
import { SettingsSubpage } from './SettingsSubpage.js'

export function AboutPage() {
  useTranslation()

  return (
    <SettingsSubpage title={tr('About')}>
      <AboutCard />
    </SettingsSubpage>
  )
}
