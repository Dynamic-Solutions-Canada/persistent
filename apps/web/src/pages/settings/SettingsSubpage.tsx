/**
 * The frame of every page the Settings index opens: Back to Settings, the page's
 * heading, then its cards at the app's 12px rhythm.
 */
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import Stack from '@mui/joy/Stack'
import { tr } from '../../localization/i18n.js'
import { ParentPageLink } from '../../components/ParentPageLink.js'
import { SectionHeading } from '../../components/SectionHeading.js'
import { SETTINGS_PATH } from './settingsRoutes.js'

export function SettingsSubpage({
  title,
  subtitle,
  children,
}: {
  title: ReactNode
  subtitle?: ReactNode
  children: ReactNode
}) {
  useTranslation()

  return (
    <Stack spacing={1.5}>
      <ParentPageLink to={SETTINGS_PATH}>
        {tr('Back to Settings')}
      </ParentPageLink>
      <SectionHeading title={title} subtitle={subtitle} />
      {children}
    </Stack>
  )
}
