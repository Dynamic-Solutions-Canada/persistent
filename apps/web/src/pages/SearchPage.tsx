/**
 * Search across every list (GitHub issue #29): what needs attention now, what is
 * coming up, notes, and History. Opened from the search icon in the top bar; the
 * query lives in the URL (`?q=`) so Back and a refresh keep it.
 *
 * Current, Upcoming and Notes are filtered in memory from the same list hooks
 * their screens use (`data/lists.ts`), so results show exactly the cards those
 * screens show. History is paged, so the server searches it with the same
 * matching rule (`reminderMatchesSearch`), a moment after typing stops.
 */
import { useTranslation } from 'react-i18next'
import { tr } from '../localization/i18n.js'
import { useSearchParams } from 'react-router-dom'
import Stack from '@mui/joy/Stack'
import Input from '@mui/joy/Input'
import IconButton from '@mui/joy/IconButton'
import Button from '@mui/joy/Button'
import Typography from '@mui/joy/Typography'
import SearchIcon from '@mui/icons-material/Search'
import CloseIcon from '@mui/icons-material/Close'
import SearchOffRoundedIcon from '@mui/icons-material/SearchOffRounded'
import ManageSearchRoundedIcon from '@mui/icons-material/ManageSearchRounded'
import { EmptyState } from '@dynamic-solutions-canada/web-app-kit'
import {
  MAX_SEARCH_QUERY_LENGTH,
  reminderMatchesSearch,
  searchTerms,
} from '@persistent/shared'
import {
  useAttentionList,
  useNotesList,
  useUpcomingList,
} from '../data/lists.js'
import { useHistorySearch } from '../data/occurrences.js'
import { useReminders } from '../data/reminders.js'
import { useReceivedShares } from '../data/shares.js'
import { useSettings } from '../settings/useSettings.js'
import { useAuth } from '../auth/useAuth.js'
import { useDebouncedValue } from '../lib/useDebouncedValue.js'
import { SectionHeading } from '../components/SectionHeading.js'
import { AttentionReminderCard } from '../components/AttentionReminderCard.js'
import { UpcomingReminderCard } from '../components/UpcomingReminderCard.js'
import { NotesSection } from '../components/NotesSection.js'
import { HistoryOccurrenceCard } from '../components/HistoryOccurrenceCard.js'
import { sharingState } from '../components/sharingState.js'

/** How long typing must pause before History, which needs the server, is searched. */
const HISTORY_SEARCH_DELAY_MS = 300

export function SearchPage() {
  useTranslation()
  const [params, setParams] = useSearchParams()
  const query = params.get('q') ?? ''
  const terms = searchTerms(query)
  const searching = terms.length > 0
  const { user } = useAuth()
  const { timeFormat } = useSettings()

  // The in-memory lists, filtered by the same rule the server uses for History.
  const attention = useAttentionList()
  const upcoming = useUpcomingList()
  const notes = useNotesList()
  const matches = <
    T extends { reminder: Parameters<typeof reminderMatchesSearch>[0] },
  >(
    items: T[],
  ) =>
    searching
      ? items.filter((item) => reminderMatchesSearch(item.reminder, terms))
      : []
  const attentionHits = matches(attention.items)
  const upcomingHits = matches(upcoming.items)
  const noteHits = matches(notes.items)

  // History through the server, once typing pauses.
  const historyQuery = useDebouncedValue(query, HISTORY_SEARCH_DELAY_MS)
  const history = useHistorySearch(searching ? historyQuery : '')
  const historyHits = (history.data?.pages ?? []).flatMap(
    (page) => page.occurrences ?? [],
  )
  const reminders = useReminders()
  const received = useReceivedShares()
  const ownedById = new Map((reminders.data ?? []).map((r) => [r.id, r]))
  const receivedIds = new Set((received.data ?? []).map((r) => r.id))

  const listsReady = attention.ready && upcoming.ready && notes.ready
  // History is settled once its search answered, or could not run: failed, or
  // paused while offline. Either way the rest of the page must not wait on it.
  const historyUnavailable =
    searching && (history.isError || history.fetchStatus === 'paused')
  const historySettled =
    historyUnavailable ||
    (historyQuery === query && (history.data !== undefined || !searching))
  const nothingFound =
    searching &&
    listsReady &&
    historySettled &&
    attentionHits.length +
      upcomingHits.length +
      noteHits.length +
      historyHits.length ===
      0

  /** Keep the query in the URL, replacing rather than stacking history entries. */
  const setQuery = (next: string) =>
    setParams(next ? { q: next } : {}, { replace: true })

  return (
    <Stack spacing={3}>
      <Input
        // eslint-disable-next-line jsx-a11y/no-autofocus -- the person opened Search to type
        autoFocus
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={tr('Search reminders and notes')}
        startDecorator={<SearchIcon />}
        endDecorator={
          query ? (
            <IconButton
              variant="plain"
              color="neutral"
              size="sm"
              aria-label={tr('Clear search')}
              title={tr('Clear search')}
              onClick={() => setQuery('')}
            >
              <CloseIcon />
            </IconButton>
          ) : undefined
        }
        slotProps={{
          input: {
            type: 'search',
            maxLength: MAX_SEARCH_QUERY_LENGTH,
            'aria-label': tr('Search reminders and notes'),
          },
        }}
        // The input is a search field for assistive tech, but the browser's own
        // clear button would sit beside the one above, so it is hidden.
        sx={{
          '& input::-webkit-search-cancel-button': { display: 'none' },
        }}
      />

      {!searching && (
        <EmptyState
          icon={<ManageSearchRoundedIcon />}
          title={tr('empty.search-start.title')}
          description={tr(
            'Find reminders and notes by their title, details, checklist items or medication names, including History.',
          )}
        />
      )}
      {nothingFound && (
        <EmptyState
          icon={<SearchOffRoundedIcon />}
          title={tr('empty.search.title')}
          description={tr(
            'Nothing matches. Search looks at titles, details, checklist items and medication names.',
          )}
        />
      )}

      {attentionHits.length > 0 && (
        <Stack spacing={1.5}>
          <SectionHeading title={tr('Current')} />
          {attentionHits.map(
            ({ reminder, occurrence, received: isReceived }) => (
              <AttentionReminderCard
                key={occurrence.id}
                reminder={reminder}
                occurrence={occurrence}
                received={isReceived}
                timeFormat={timeFormat}
                timeZone={isReceived ? user?.timeZone : undefined}
              />
            ),
          )}
        </Stack>
      )}

      {upcomingHits.length > 0 && (
        <Stack spacing={1.5}>
          <SectionHeading title={tr('Upcoming')} />
          {upcomingHits.map((item) => (
            <UpcomingReminderCard
              key={item.reminder.id}
              item={item}
              timeFormat={timeFormat}
              accountTimeZone={user?.timeZone}
            />
          ))}
        </Stack>
      )}

      <NotesSection notes={noteHits} />

      {historyHits.length > 0 && (
        <Stack spacing={1.5}>
          <SectionHeading title={tr('History')} />
          {historyHits.map((occurrence) => (
            <HistoryOccurrenceCard
              key={occurrence.id}
              occurrence={occurrence}
              sharing={
                receivedIds.has(occurrence.reminderId)
                  ? 'shared'
                  : sharingState(
                      ownedById.get(occurrence.reminderId) ?? {
                        shareCount: 0,
                        invitationCount: 0,
                      },
                    )
              }
              timeFormat={timeFormat}
              timeZone={user?.timeZone}
            />
          ))}
          {history.hasNextPage && (
            <Button
              variant="outlined"
              color="neutral"
              loading={history.isFetchingNextPage}
              onClick={() => void history.fetchNextPage()}
            >
              {tr('Show more')}
            </Button>
          )}
        </Stack>
      )}
      {searching && !historySettled && (
        <Typography level="body-sm" sx={{ color: 'text.tertiary' }}>
          {tr('Searching History…')}
        </Typography>
      )}
      {historyUnavailable && (
        <Typography level="body-sm" sx={{ color: 'text.tertiary' }}>
          {tr(
            "History couldn't be searched right now. Other results are shown.",
          )}
        </Typography>
      )}
    </Stack>
  )
}
