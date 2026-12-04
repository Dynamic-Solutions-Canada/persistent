/**
 * The list screens' Sort & filter control (GitHub issues #30–#32): an icon
 * button beside the list's heading that opens one compact dialog with Sort,
 * Group and, where the list allows it, Filter sections. Modelled on
 * PrintStream's combined toolbar menu, but always one button: these lists sit
 * in a 640px column where separate dropdowns would crowd the heading.
 *
 * The button carries a dot whenever the list is not in its default view, so a
 * sorted, grouped or filtered list never looks like the default one. Filters
 * also leave a "N hidden" line under the heading (`ListViewHiddenNotice`).
 * A dialog rather than a menu so Android Back closes it (BackAwareModal).
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { tr } from '../localization/i18n.js'
import Badge from '@mui/joy/Badge'
import Box from '@mui/joy/Box'
import Button from '@mui/joy/Button'
import Checkbox from '@mui/joy/Checkbox'
import DialogActions from '@mui/joy/DialogActions'
import DialogContent from '@mui/joy/DialogContent'
import DialogTitle from '@mui/joy/DialogTitle'
import FormControl from '@mui/joy/FormControl'
import FormLabel from '@mui/joy/FormLabel'
import IconButton from '@mui/joy/IconButton'
import ModalDialog from '@mui/joy/ModalDialog'
import Radio from '@mui/joy/Radio'
import RadioGroup from '@mui/joy/RadioGroup'
import Stack from '@mui/joy/Stack'
import Switch from '@mui/joy/Switch'
import Typography from '@mui/joy/Typography'
import TuneRoundedIcon from '@mui/icons-material/TuneRounded'
import type { ReminderType } from '@persistent/shared'
import { BackAwareModal } from './BackAwareModal.js'
import { noteTypeLabel, reminderTypeLabel } from '../lib/format.js'
import {
  DEFAULT_LIST_VIEW,
  LIST_VIEW_OPTIONS,
  isCustomView,
  type GroupKey,
  type ListName,
  type ListView,
  type OwnerFilter,
  type SortKey,
} from '../lib/listView.js'

/** Each sort's label; "default" is named for what the list's own order is. */
function sortLabel(list: ListName, sort: SortKey): string {
  switch (sort) {
    case 'oldest':
      return tr('Oldest first')
    case 'title':
      return tr('Title')
    case 'newest':
      return tr('Newest first')
    default:
      return list === 'current'
        ? tr('Most urgent first')
        : list === 'upcoming'
          ? tr('Soonest first')
          : tr('Newest first')
  }
}

function groupLabel(group: GroupKey): string {
  switch (group) {
    case 'type':
      return tr('Type')
    case 'date':
      return tr('Date')
    case 'shared':
      return tr('Mine or shared')
    default:
      return tr('No grouping')
  }
}

function ownerLabel(owner: OwnerFilter): string {
  switch (owner) {
    case 'mine':
      return tr('Mine')
    case 'shared':
      return tr('Shared with me')
    default:
      return tr('Everyone’s')
  }
}

export function ListViewControl({
  list,
  view,
  onChange,
}: {
  list: ListName
  view: ListView
  onChange: (next: ListView) => void
}) {
  useTranslation()
  const [open, setOpen] = useState(false)
  const options = LIST_VIEW_OPTIONS[list]
  const title = options.filters ? tr('Sort & filter') : tr('Sort & group')
  const typeLabel = list === 'notes' ? noteTypeLabel : reminderTypeLabel
  const set = (patch: Partial<ListView>) => onChange({ ...view, ...patch })
  // No stored types means every type is shown.
  const shownTypes = view.types.length > 0 ? view.types : [...options.types]
  /** Tick or untick a type; ticking them all stores "every type" again. */
  const toggleType = (type: ReminderType, on: boolean) => {
    const next = on
      ? [...shownTypes, type]
      : shownTypes.filter((existing) => existing !== type)
    set({ types: next.length >= options.types.length ? [] : next })
  }

  return (
    <>
      <Badge
        invisible={!isCustomView(view)}
        size="sm"
        color="primary"
        badgeInset="14%"
      >
        <IconButton
          variant="plain"
          color="neutral"
          size="sm"
          // The dot is visual only, so the name says when the list is changed.
          aria-label={
            isCustomView(view) ? tr('{{v0}} (changed)', { v0: title }) : title
          }
          title={title}
          onClick={() => setOpen(true)}
        >
          <TuneRoundedIcon />
        </IconButton>
      </Badge>
      <BackAwareModal open={open} onClose={() => setOpen(false)}>
        <ModalDialog
          sx={{
            width: 'min(420px, calc(100vw - 32px))',
            maxHeight: '90%',
            overflowY: 'auto',
          }}
        >
          <DialogTitle>{title}</DialogTitle>
          <DialogContent sx={{ overflow: 'visible' }}>
            <Stack spacing={2.5}>
              <FormControl>
                <FormLabel>{tr('Sort')}</FormLabel>
                <RadioGroup
                  value={view.sort}
                  onChange={(event) =>
                    set({ sort: event.target.value as SortKey })
                  }
                >
                  {options.sorts.map((sort) => (
                    <Radio
                      key={sort}
                      value={sort}
                      label={sortLabel(list, sort)}
                    />
                  ))}
                </RadioGroup>
              </FormControl>

              <FormControl>
                <FormLabel>{tr('Group by')}</FormLabel>
                <RadioGroup
                  value={view.group}
                  onChange={(event) =>
                    set({ group: event.target.value as GroupKey })
                  }
                >
                  {options.groups.map((group) => (
                    <Radio
                      key={group}
                      value={group}
                      label={groupLabel(group)}
                    />
                  ))}
                </RadioGroup>
              </FormControl>

              {options.filters && (
                <Stack
                  spacing={1.5}
                  role="group"
                  aria-labelledby={`${list}-view-show`}
                >
                  <Typography id={`${list}-view-show`} level="title-sm">
                    {tr('Show')}
                  </Typography>
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
                    {options.types.map((type) => (
                      <Checkbox
                        key={type}
                        label={typeLabel(type)}
                        checked={shownTypes.includes(type)}
                        // The last type shown cannot be unticked: a list
                        // filtered to nothing reads as an empty list.
                        disabled={
                          shownTypes.length === 1 && shownTypes[0] === type
                        }
                        onChange={(event) =>
                          toggleType(type, event.target.checked)
                        }
                      />
                    ))}
                  </Box>
                  <RadioGroup
                    value={view.owner}
                    onChange={(event) =>
                      set({ owner: event.target.value as OwnerFilter })
                    }
                  >
                    {(['all', 'mine', 'shared'] as const).map((owner) => (
                      <Radio
                        key={owner}
                        value={owner}
                        label={ownerLabel(owner)}
                      />
                    ))}
                  </RadioGroup>
                  {list === 'upcoming' && (
                    <FormControl
                      orientation="horizontal"
                      sx={{ justifyContent: 'space-between' }}
                    >
                      <FormLabel>{tr('Paused reminders')}</FormLabel>
                      <Switch
                        checked={view.showPaused}
                        onChange={(event) =>
                          set({ showPaused: event.target.checked })
                        }
                      />
                    </FormControl>
                  )}
                </Stack>
              )}
            </Stack>
          </DialogContent>
          <DialogActions>
            {/* Close, not Done: in this app Done only ever completes a reminder. */}
            <Button onClick={() => setOpen(false)}>{tr('Close')}</Button>
            <Button
              variant="plain"
              color="neutral"
              disabled={!isCustomView(view)}
              onClick={() => onChange(DEFAULT_LIST_VIEW)}
            >
              {tr('Reset')}
            </Button>
          </DialogActions>
        </ModalDialog>
      </BackAwareModal>
    </>
  )
}

/**
 * The line under a filtered list's heading saying how much the filters hide,
 * with a way to show everything again. Renders nothing when nothing is hidden.
 */
export function ListViewHiddenNotice({
  hidden,
  onShowAll,
}: {
  hidden: number
  onShowAll: () => void
}) {
  useTranslation()
  if (hidden === 0) return null
  return (
    <Stack direction="row" spacing={1} alignItems="center">
      <Typography level="body-sm" sx={{ color: 'text.tertiary' }}>
        {tr('list.hidden-by-filters', { count: hidden })}
      </Typography>
      <Button variant="plain" size="sm" onClick={onShowAll}>
        {tr('Show all')}
      </Button>
    </Stack>
  )
}
