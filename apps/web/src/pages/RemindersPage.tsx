/**
 * Current: what needs dealing with right now. Each FIRED/ESCALATED/SNOOZED
 * occurrence is its own attention card. A reminder with
 * several times of day can show several cards at once, each confirmed
 * independently, most recently fired first (`lib/firingOrder.ts`).
 *
 * What is merely *scheduled* lives on its own tab (`UpcomingPage`). The two answer
 * different questions — "what do I have to deal with" versus "what is coming" —
 * and ran together as one column for long enough to prove that a divider between
 * them wasn't enough separation once either group got long.
 *
 * **Notes have their own tab** (`pages/NotesPage.tsx`). They sat at the foot of this
 * screen while there were only ever one or two, but this screen answers "is anything
 * waiting on me?" — and a page of kept reference material under the answer turns that
 * into a scroll. Nothing about a note belongs to it either: no status, no Done, no
 * Snooze, because there is no occurrence to act on.
 *
 * Tapping a card opens the reading dialog. Its actions live with the full content,
 * and native notification links open that same dialog.
 */
import { useTranslation } from 'react-i18next'
import { tr } from '../localization/i18n.js'
import Stack from '@mui/joy/Stack'
import Typography from '@mui/joy/Typography'
import { SectionHeading } from '../components/SectionHeading.js'
import { useAttentionList } from '../data/lists.js'
import { useListView } from '../lib/listView.js'
import { arrangeList } from '../lib/listArrange.js'
import { ListViewControl } from '../components/ListViewControl.js'
import { GroupedList } from '../components/GroupedList.js'
import { IncomingRequests } from '../components/IncomingRequests.js'
import { CreateFab } from '../components/CreateFab.js'
import { besideCreateFab } from '../lib/fixedControlSizes.js'
import { useSettings } from '../settings/useSettings.js'
import { AttentionReminderCard } from '../components/AttentionReminderCard.js'
import { PullToRefresh } from '../components/PullToRefresh.js'
import { useAuth } from '../auth/useAuth.js'
import { useSentAssignments } from '../data/assignments.js'
import Button from '@mui/joy/Button'
import { Link as RouterLink } from 'react-router-dom'
import { EmptyState } from '@dynamic-solutions-canada/web-app-kit'
import DoneAllRoundedIcon from '@mui/icons-material/DoneAllRounded'

export function RemindersPage() {
  useTranslation()
  const attention = useAttentionList()
  const { user } = useAuth()
  const [view, setView] = useListView('current')
  const arranged = arrangeList(
    'current',
    attention.items,
    view,
    new Date(),
    user?.timeZone,
  )
  const sentAssignments = useSentAssignments()
  const { timeFormat } = useSettings()

  return (
    <PullToRefresh onRefresh={() => attention.refetch().then(() => undefined)}>
      <Stack spacing={3}>
        {/* Requests come first: answering them is the one thing here that can
            add to the list below, and a request's push opens this screen. */}
        <IncomingRequests />
        <Stack spacing={1.5}>
          <SectionHeading
            title={tr('Current')}
            subtitle={tr('Reminders still waiting to be confirmed.')}
            action={
              attention.items.length > 0 ? (
                <ListViewControl
                  list="current"
                  view={view}
                  onChange={setView}
                />
              ) : undefined
            }
          />

          {attention.isLoading && (
            <Typography level="body-sm">{tr('Loading…')}</Typography>
          )}
          {/* An empty Current is the *good* state — everything is confirmed — so it
              says so and points at the tab that has something to show, rather than
              reading like an error or an empty app. */}
          {attention.ready && attention.items.length === 0 && (
            <EmptyState
              icon={<DoneAllRoundedIcon />}
              title={tr('empty.current.title')}
              description={tr(
                "Nothing needs confirming right now. Check Upcoming for what's scheduled.",
              )}
            />
          )}

          <GroupedList
            groups={arranged.groups}
            renderItem={({ reminder, occurrence, received }) => (
              <AttentionReminderCard
                key={occurrence.id}
                reminder={reminder}
                occurrence={occurrence}
                received={received}
                timeFormat={timeFormat}
                timeZone={received ? user?.timeZone : undefined}
              />
            )}
          />
        </Stack>

        {sentAssignments.data && sentAssignments.data.length > 0 && (
          <Stack spacing={1.5}>
            <SectionHeading
              title={tr('Assigned by me')}
              subtitle={tr('Track reminders you made for someone else.')}
            />
            {/* Sized to its label and start-aligned, like the other outlined links
                to another page, and kept out of the floating New reminder button's
                column: full width, it ran under that button whenever the end of
                this list sat at the bottom of the window. A long label wraps
                between words instead. */}
            <Button
              component={RouterLink}
              to="/assigned"
              variant="outlined"
              color="neutral"
              sx={{
                alignSelf: 'flex-start',
                maxWidth: besideCreateFab(),
                minWidth: 'min-content',
                textAlign: 'center',
              }}
            >
              {tr('View assignments')}
            </Button>
          </Stack>
        )}

        <CreateFab />
      </Stack>
    </PullToRefresh>
  )
}
