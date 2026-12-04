import { createElement } from 'react'
import { useTranslation } from 'react-i18next'
import { tr } from '../localization/i18n.js'
/**
 * Icons for a reminder's type and an occurrence's status (doneness / snoozed /
 * escalated). Centralized so the mapping stays consistent wherever
 * reminders/occurrences are listed.
 *
 * Every lookup goes through `lookup`, which tolerates a key this build doesn't
 * know. The maps stay exhaustive over the current enums — adding a type still
 * forces an icon — but a value from outside them (a restored cache written by an
 * older release, a server enum the client hasn't shipped yet) must degrade to a
 * generic icon rather than resolve to `undefined`: React rejects an undefined
 * element type outright, so one unknown value would take down the whole view
 * rather than one row of it.
 *
 * The looked-up icon is rendered with `createElement` rather than assigned to a
 * capitalised local and used as JSX, which would read as a component declared
 * during render (`react-hooks/static-components`).
 */
import Chip from '@mui/joy/Chip'
import type { ColorPaletteProp } from '@mui/joy/styles'
import type { SvgIconComponent } from '@mui/icons-material'
import MedicationIcon from '@mui/icons-material/Medication'
import ChecklistIcon from '@mui/icons-material/Checklist'
import NotificationsNoneIcon from '@mui/icons-material/NotificationsNone'
import StickyNote2OutlinedIcon from '@mui/icons-material/StickyNote2Outlined'
import NotificationsActiveIcon from '@mui/icons-material/NotificationsActive'
import SnoozeIcon from '@mui/icons-material/Snooze'
import CampaignIcon from '@mui/icons-material/Campaign'
import CheckCircleIcon from '@mui/icons-material/CheckCircle'
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutline'
import SkipNextIcon from '@mui/icons-material/SkipNext'
import type { OccurrenceStatus, ReminderType } from '@persistent/shared'
import { noteTypeLabel, reminderTypeLabel } from '../lib/format.js'

type IconSize = 'small' | 'medium' | 'large' | 'inherit'

/** Map lookup that survives a key from outside the enum (see the file header). */
function lookup<T>(map: Record<string, T>, key: string, fallback: T): T {
  return map[key] ?? fallback
}

/** The type icon's size beside a title, in px (MUI's `small`). */
export const TITLE_TYPE_ICON_SIZE = 20

/**
 * How far content under an icon-led title is indented so it lines up with the
 * title's text: the icon plus the row's `spacing={1}` gap, in px.
 */
export const TITLE_TEXT_INSET = TITLE_TYPE_ICON_SIZE + 8

const TYPE_ICON: Record<ReminderType, SvgIconComponent> = {
  NONE: NotificationsNoneIcon,
  TODO: ChecklistIcon,
  MEDICATION: MedicationIcon,
}

export function TypeIcon({
  type,
  note = false,
  fontSize = 'small',
  size,
}: {
  type: ReminderType
  /**
   * The item is a note. A plain note shows a note rather than a bell, which
   * would claim it notifies; a checklist note keeps the checklist icon.
   */
  note?: boolean
  fontSize?: IconSize
  /** Explicit pixel size; overrides fontSize when set. */
  size?: number
}) {
  useTranslation()
  const plainNote = note && type === 'NONE'
  // aria-label (not titleAccess) so no <title> text leaks into e.g. Select values.
  return createElement(
    plainNote
      ? StickyNote2OutlinedIcon
      : lookup(TYPE_ICON, type, NotificationsNoneIcon),
    {
      fontSize,
      sx: size ? { fontSize: size } : undefined,
      role: 'img',
      'aria-label': plainNote ? noteTypeLabel(type) : reminderTypeLabel(type),
    },
  )
}

const STATUS_ICON: Record<OccurrenceStatus, SvgIconComponent> = {
  PENDING: NotificationsActiveIcon,
  FIRED: NotificationsActiveIcon,
  ACKNOWLEDGED: CheckCircleIcon,
  SNOOZED: SnoozeIcon,
  ESCALATED: CampaignIcon,
  MISSED: ErrorOutlineIcon,
  SUPERSEDED: SkipNextIcon,
}

const STATUS_TITLE: Record<OccurrenceStatus, string> = {
  PENDING: 'Scheduled',
  FIRED: 'Due',
  ACKNOWLEDGED: 'Done',
  SNOOZED: 'Snoozed',
  ESCALATED: 'Escalated',
  MISSED: 'Missed',
  SUPERSEDED: 'Superseded',
}

export function StatusIcon({
  status,
  fontSize = 'small',
}: {
  status: OccurrenceStatus
  fontSize?: IconSize
}) {
  useTranslation()
  return createElement(lookup(STATUS_ICON, status, NotificationsActiveIcon), {
    fontSize,
    role: 'img',
    'aria-label': tr(lookup(STATUS_TITLE, status, status)),
  })
}

const STATUS_COLOR: Record<OccurrenceStatus, ColorPaletteProp> = {
  PENDING: 'neutral',
  FIRED: 'warning',
  ACKNOWLEDGED: 'success',
  SNOOZED: 'primary',
  ESCALATED: 'danger',
  MISSED: 'danger',
  SUPERSEDED: 'neutral',
}

/** A colored, labeled status chip (e.g. green "Done", red "Missed") for list rows. */
export function StatusChip({ status }: { status: OccurrenceStatus }) {
  useTranslation()
  const icon = createElement(
    lookup(STATUS_ICON, status, NotificationsActiveIcon),
    { sx: { fontSize: 16 } },
  )
  return (
    <Chip
      size="sm"
      variant="soft"
      color={lookup(STATUS_COLOR, status, 'neutral')}
      startDecorator={icon}
    >
      {tr(lookup(STATUS_TITLE, status, status))}
    </Chip>
  )
}
