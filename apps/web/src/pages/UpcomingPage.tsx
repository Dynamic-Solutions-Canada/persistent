/**
 * Upcoming: every reminder that isn't nagging right now, in soonest-fire order,
 * with paused and exhausted schedules sinking to the bottom. Confirmed
 * single-firing reminders leave this view; their firings remain in History.
 *
 * Rows open the reading dialog, with Edit one step away. New reminder remains
 * available from the floating action button.
 *
 * Reminders with an active firing are deliberately absent: they are on Current,
 * as attention cards. One reminder therefore appears in
 * exactly one of the two tabs at a time, which is what stops a busy morning
 * listing the same thing twice with different affordances.
 *
 * **Notes** (schedule kind `never`) are absent for the same reason — they have their
 * own tab (`pages/NotesPage.tsx`). Nothing about them is upcoming or ever will be, so
 * listing them here would put them in a queue they can never reach the front of.
 */
import { useTranslation } from 'react-i18next'
import { tr } from '../localization/i18n.js'
import Stack from '@mui/joy/Stack'
import Typography from '@mui/joy/Typography'
import { SectionHeading } from '../components/SectionHeading.js'
import { useUpcomingList } from '../data/lists.js'
import { useListView, withoutFilters } from '../lib/listView.js'
import { arrangeList } from '../lib/listArrange.js'
import {
  ListViewControl,
  ListViewHiddenNotice,
} from '../components/ListViewControl.js'
import { GroupedList } from '../components/GroupedList.js'
import { UpcomingReminderCard } from '../components/UpcomingReminderCard.js'
import { CreateFab } from '../components/CreateFab.js'
import { useSettings } from '../settings/useSettings.js'
import { useAuth } from '../auth/useAuth.js'
import { PullToRefresh } from '../components/PullToRefresh.js'
import { EmptyState } from '@dynamic-solutions-canada/web-app-kit'
import ScheduleRoundedIcon from '@mui/icons-material/ScheduleRounded'

export function UpcomingPage() {
  useTranslation()
  const upcoming = useUpcomingList()
  const { user } = useAuth()
  const [view, setView] = useListView('upcoming')
  const arranged = arrangeList(
    'upcoming',
    upcoming.items,
    view,
    new Date(),
    user?.timeZone,
  )
  const { timeFormat } = useSettings()

  return (
    <PullToRefresh onRefresh={() => upcoming.refetch().then(() => undefined)}>
      <Stack spacing={3}>
        <Stack spacing={1.5}>
          <SectionHeading
            title={tr('Upcoming')}
            subtitle={tr('Everything coming up.')}
            action={
              upcoming.items.length > 0 ? (
                <ListViewControl
                  list="upcoming"
                  view={view}
                  onChange={setView}
                />
              ) : undefined
            }
          />
          <ListViewHiddenNotice
            hidden={arranged.hidden}
            onShowAll={() => setView(withoutFilters(view))}
          />

          {upcoming.isLoading && (
            <Typography level="body-sm">{tr('Loading…')}</Typography>
          )}
          {upcoming.ready && upcoming.items.length === 0 && (
            <EmptyState
              icon={<ScheduleRoundedIcon />}
              title={tr('empty.upcoming.title')}
              description={tr(
                'Nothing scheduled. Anything due right now is on Current.',
              )}
            />
          )}

          <Stack spacing={1.5}>
            <GroupedList
              groups={arranged.groups}
              renderItem={(item) => (
                <UpcomingReminderCard
                  key={item.reminder.id}
                  item={item}
                  timeFormat={timeFormat}
                  accountTimeZone={user?.timeZone}
                />
              )}
            />
          </Stack>
        </Stack>

        <CreateFab />
      </Stack>
    </PullToRefresh>
  )
}
