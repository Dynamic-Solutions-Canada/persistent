/**
 * Create / edit a reminder. This file owns the form state, the save/delete
 * mutations and the tab shell; each tab's fields live in a sibling file, and the
 * state <-> DTO conversions live in `formState.ts`.
 */
import { useTranslation, Trans } from 'react-i18next'
import { tr } from '../../localization/i18n.js'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import Stack from '@mui/joy/Stack'
import Typography from '@mui/joy/Typography'
import FormControl from '@mui/joy/FormControl'
import FormLabel from '@mui/joy/FormLabel'
import Switch from '@mui/joy/Switch'
import Button from '@mui/joy/Button'
import Alert from '@mui/joy/Alert'
import Divider from '@mui/joy/Divider'
import Sheet from '@mui/joy/Sheet'
import Tabs from '@mui/joy/Tabs'
import TabList from '@mui/joy/TabList'
import Tab, { tabClasses } from '@mui/joy/Tab'
import TabPanel from '@mui/joy/TabPanel'
import ShareIcon from '@mui/icons-material/Share'
import {
  isTimeless,
  type Occurrence,
  type ReminderType,
  type ScheduleKind,
  type ShareInput,
} from '@persistent/shared'
import { extractErrorMessage } from '../../localization/errorMessage.js'
import {
  useReminders,
  useCreateReminder,
  useUpdateReminder,
  useDeleteReminder,
  useCheckReminderItem,
} from '../../data/reminders.js'
import {
  useAckOccurrence,
  useActiveOccurrences,
  useCheckOccurrenceItem,
} from '../../data/occurrences.js'
import { useReceivedShares } from '../../data/shares.js'
import {
  useCreateAssignment,
  useReceivedAssignments,
} from '../../data/assignments.js'
import { compareFirings } from '../../lib/firingOrder.js'
import { isNote as isNoteReminder } from '../../lib/notes.js'
import {
  hasConsumedOneTimeSchedule,
  showScheduleEnabled,
} from './scheduleControls.js'
import { fireSummary } from '../../lib/schedule-preview.js'
import { formatWhen } from '../../lib/datetime.js'
import { withFormErrors } from '../../lib/formErrors.js'
import { sendOrQueue } from '../../lib/sendOrQueue.js'
import { useSettings } from '../../settings/useSettings.js'
import { useAuth } from '../../auth/useAuth.js'
import { useToast } from '../../components/ToastProvider.js'
import { setBackInterceptor } from '../../native/backInterceptor.js'
import { parentRoute } from '../../native/useNativeBack.js'
import { DetailsTab } from './DetailsTab.js'
import { ScheduleTab } from './ScheduleTab.js'
import { NotificationsTab } from './NotificationsTab.js'
import { EscalationTab } from './EscalationTab.js'
import { ClearPendingDialog } from './ClearPendingDialog.js'
import { DiscardChangesDialog } from './DiscardChangesDialog.js'
import { ReminderSharing } from '../../components/ReminderSharing.js'
import { ShareCountChip } from '../../components/ShareCountChip.js'
import {
  PINNED_FOOTER_ATTRIBUTE,
  useKeyboardOpen,
} from '../../lib/focusedField.js'
import {
  defaultKindForType,
  emptyForm,
  emptyMedication,
  fromReminder,
  isFormDirty,
  offersToClearPending,
  previewInput,
  todoNeedsItems,
  toInput,
  type FormState,
  type MedicationRow,
  type TodoRow,
} from './formState.js'

export function ReminderEditorPage({
  reminderId,
  variant = 'reminder',
  onClose,
  onFinished,
  registerClose,
}: {
  reminderId?: string
  /**
   * What a new item is. A note gets its own simpler editor: title plus text or a
   * checklist, with no schedule, notification or escalation settings and no
   * assigning. An existing item's own schedule decides instead.
   */
  variant?: 'reminder' | 'note'
  onClose?: () => void
  onFinished?: (destination: string) => void
  registerClose?: (handler: () => void) => void
} = {}) {
  useTranslation()
  const { id: routeId } = useParams()
  const id = reminderId ?? routeId
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const reminders = useReminders()
  const received = useReceivedShares()
  const receivedAssignments = useReceivedAssignments()
  const create = useCreateReminder()
  const createAssignment = useCreateAssignment()
  const update = useUpdateReminder()
  const remove = useDeleteReminder()
  const [error, setError] = useState<string | null>(null)
  const [shareOpen, setShareOpen] = useState(false)
  // With the keyboard up a phone has too little height for pinned actions and the
  // field being typed into, so the actions return to the end of the form.
  const keyboardOpen = useKeyboardOpen()
  const pinActions = Boolean(onClose) && !keyboardOpen
  const [draftShares, setDraftShares] = useState<ShareInput[]>([])
  const [draftMode, setDraftMode] = useState<'share' | 'assign'>('share')
  const [draftAssignee, setDraftAssignee] = useState('')
  const toast = useToast()
  const { timeFormat } = useSettings()
  const { user, offline } = useAuth()

  const active = useActiveOccurrences()
  const ack = useAckOccurrence()
  const checkOccurrenceItem = useCheckOccurrenceItem()
  const checkNoteItem = useCheckReminderItem()
  const shared = received.data?.find(
    (item) => item.id === id && item.permission === 'EDIT',
  )
  const assignedToMe = receivedAssignments.data?.find(
    (item) => item.reminderId === id,
  )
  const existing = useMemo(
    () =>
      reminders.data?.find((r) => r.id === id) ??
      shared?.editableReminder ??
      undefined,
    [reminders.data, shared, id],
  )
  // A schedule's clock times are its owner's: the sharer's for a reminder shared
  // with this person, otherwise this account's.
  const scheduleZone = shared?.ownerTimeZone ?? user?.timeZone
  const [form, setForm] = useState<FormState>(() =>
    existing
      ? fromReminder(existing, scheduleZone)
      : emptyForm({
          timeZone: scheduleZone,
          note: variant === 'note',
          // Absent on a profile saved by an older server, which keeps the guard.
          confirmDone: user?.confirmDoneDefault ?? true,
        }),
  )
  // The state the editor was opened in, to tell edits from the untouched form.
  const [original, setOriginal] = useState<FormState>(form)
  const [expectedUpdatedAt, setExpectedUpdatedAt] = useState(
    existing?.updatedAt,
  )
  // Where to go once the user confirms discarding; null = no prompt showing.
  const [discardTo, setDiscardTo] = useState<string | null>(null)
  // The pending firings the "Clear the old notification?" prompt is asking about;
  // null = no prompt showing.
  const [clearPrompt, setClearPrompt] = useState<Occurrence[] | null>(null)
  // Set while leaving deliberately (saved, deleted, or discarded), so the guard
  // doesn't challenge a departure the user already agreed to.
  const [leaving, setLeaving] = useState(false)

  // Whether the form is still there to show a failure; it can be closed mid-save.
  const showing = useRef(false)
  useEffect(() => {
    showing.current = true
    return () => {
      showing.current = false
    }
  }, [])

  /** Close the dialog. The form counts as gone at once, not after its exit animation. */
  const closeForm = useCallback(() => {
    showing.current = false
    onClose?.()
  }, [onClose])

  // If the reminder loads after first render (deep link), hydrate once.
  const [hydratedId, setHydratedId] = useState<string | null>(
    existing?.id ?? null,
  )
  if (existing && existing.id !== hydratedId) {
    const hydrated = fromReminder(existing, scheduleZone)
    setForm(hydrated)
    // Re-baseline too, or the reminder simply arriving would read as an edit.
    setOriginal(hydrated)
    setHydratedId(existing.id)
    setExpectedUpdatedAt(existing.updatedAt)
  }

  const dirty =
    !leaving &&
    (isFormDirty(original, form) ||
      (!id && (draftShares.length > 0 || draftMode === 'assign')))

  useEffect(() => {
    if (!registerClose) return
    registerClose(() => {
      if (dirty) setDiscardTo('__close__')
      else closeForm()
    })
  }, [dirty, closeForm, registerClose])

  // Android Back: ask before dropping edits instead of discarding silently.
  useEffect(() => {
    return setBackInterceptor(() => {
      if (!dirty) return false
      setDiscardTo(parentRoute(window.location.pathname) ?? '/')
      return true
    })
  }, [dirty])

  /** Leave for `to`, pausing on the discard prompt when there are unsaved edits. */
  function leaveFor(to: string) {
    if (dirty) setDiscardTo(onClose ? '__close__' : to)
    else if (onClose) closeForm()
    else navigate(to)
  }

  function finish(to: string) {
    if (onFinished) onFinished(to)
    else navigate(to)
  }

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  function setMedication(
    index: number,
    key: keyof MedicationRow,
    value: string,
  ) {
    setForm((prev) => ({
      ...prev,
      medications: prev.medications.map((m, i) =>
        i === index ? { ...m, [key]: value } : m,
      ),
    }))
  }

  // Only the text changes: the row keeps the id it was minted with, so a firing
  // part-way through this checklist keeps its ticks on the right items.
  function setTodo(index: number, text: string) {
    setForm((prev) => ({
      ...prev,
      todos: prev.todos.map((t, i) => (i === index ? { ...t, text } : t)),
    }))
  }

  // The field mints the row (it needs the id to focus it), so this only places it.
  function insertTodo(index: number, row: TodoRow) {
    setForm((prev) => {
      const todos = [...prev.todos]
      todos.splice(index, 0, row)
      return { ...prev, todos }
    })
  }

  // Reordering moves whole rows, ids included, so it never disturbs the ticks an
  // in-flight firing has already recorded against those items.
  function moveTodo(from: number, to: number) {
    setForm((prev) => {
      if (to < 0 || to >= prev.todos.length || from === to) return prev
      const todos = [...prev.todos]
      const [row] = todos.splice(from, 1)
      todos.splice(to, 0, row!)
      return { ...prev, todos }
    })
  }

  // For a new reminder, the repeat default tracks the type until the user edits
  // Repeat themselves. Existing reminders keep their saved schedule. Medication
  // implies a real schedule, so it also flips the reminder to scheduled, but only
  // from the untouched default, so neither explicit When choice (Schedule it, or
  // Never) is ever undone by picking a type.
  function setType(type: ReminderType) {
    setForm((prev) => ({
      ...prev,
      type,
      ...(id
        ? {}
        : {
            kind: defaultKindForType(type),
            when:
              prev.when === 'now' && type === 'MEDICATION'
                ? 'scheduled'
                : prev.when,
          }),
    }))
  }

  // A one-time reminder fires once, so collapse multiple times down to one. The
  // "every N" count starts over at 1: "every 2 weeks" switched to Monthly should
  // not quietly become every 2 months.
  function setKind(kind: ScheduleKind) {
    setForm((prev) => ({
      ...prev,
      kind,
      every: kind === prev.kind ? prev.every : '1',
      timesOfDay:
        kind === 'once' ? prev.timesOfDay.slice(0, 1) : prev.timesOfDay,
      endDate: kind === 'once' ? '' : prev.endDate,
    }))
  }

  /**
   * Which tab to land on after saving.
   *
   * Each list is its own tab, so returning to Current unconditionally would drop the
   * user on a page that doesn't contain what they just saved. An unscheduled reminder
   * ("remind me now") gets its single firing immediately and so *is* on Current;
   * anything with a real schedule is on Upcoming; a note is on Notes.
   *
   * Judged by schedule kind rather than by the next fire time: a `once` reminder
   * left at an instant that has already passed fires straight away and lands on
   * Current, which this sends to Upcoming. That is a one-tap correction, whereas
   * resolving it properly would mean predicting the server's firing decision on
   * the client: the sort of duplicated rule that drifts.
   */
  function landingTab(kind: ScheduleKind): string {
    if (kind === 'never') return '/notes'
    return isTimeless(kind) ? '/' : '/upcoming'
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    const pending = pendingToOffer()
    if (pending.length > 0) {
      setClearPrompt(pending)
      return
    }
    await save([])
  }

  /**
   * The firings to offer clearing with this save (GitHub issue #40): those still
   * waiting for Done when the schedule itself changed. Empty when there is nothing
   * to ask (see `offersToClearPending`).
   */
  function pendingToOffer(): Occurrence[] {
    if (!id || !offersToClearPending(original, form)) return []
    return (active.data ?? []).filter((o) => o.reminderId === id)
  }

  /** Confirm firings the user chose to clear, as the Clear on a leftover firing does. */
  function clearFirings(firings: readonly Occurrence[]) {
    for (const firing of firings) ack.mutate({ id: firing.id, arg: undefined })
  }

  /**
   * Save the form. `clear` lists pending firings to confirm once the edit is saved
   * (queued after it when offline); empty leaves them for Done.
   */
  async function save(clear: readonly Occurrence[]) {
    setError(null)
    const input = toInput(form, scheduleZone)
    if (!id && draftMode === 'assign' && !draftAssignee) {
      setError(tr('Choose an assignee in Share before creating this reminder.'))
      return
    }
    if (!id && draftMode === 'assign' && !navigator.onLine) {
      setError(tr('Connect to the internet to assign this reminder.'))
      return
    }
    // Assignments are never queued, so one must not wait on a server that is down.
    if (!id && draftMode === 'assign' && offline) {
      setError(tr('connection.server-unreachable'))
      return
    }
    const destination =
      !id && draftMode === 'assign'
        ? '/assigned'
        : shared
          ? `/shared/${id}`
          : landingTab(input.schedule.kind)
    const savedMessage = tr(id ? 'Saved' : 'Created')
    setLeaving(true)
    // Preserve both the opening version and submission time through offline queueing.
    const editedAt = new Date().toISOString()
    // Without a confirmed server, an edit or a new reminder is queued (optimistically
    // applied to the cache) and replayed on reconnect; sendOrQueue then returns at once,
    // so the editor closes as it does after a save.
    try {
      let failedInvitations: string[] = []
      let awaitingResponse = false
      if (id) {
        const edit = { id, input, editedAt, expectedUpdatedAt }
        // A queued edit to someone else's reminder is not kept if the app closes
        // (lib/serializeOwnedCache.ts), so it waits for the server's answer instead.
        const ownsReminder = reminders.data?.some((r) => r.id === id) ?? false
        if (ownsReminder)
          await sendOrQueue(queryClient, edit, update.mutateAsync)
        else await withFormErrors(edit, () => update.mutateAsync(edit))
        clearFirings(clear)
      } else if (draftMode === 'assign') {
        const assignment = { recipientEmail: draftAssignee, reminder: input }
        const result = await withFormErrors(assignment, () =>
          createAssignment.mutateAsync(assignment),
        )
        if (result.invitationFailed) failedInvitations = [draftAssignee]
        awaitingResponse = result.awaitingResponse === true
      } else {
        const outcome = await sendOrQueue(
          queryClient,
          { ...input, shares: draftShares },
          create.mutateAsync,
        )
        if (!outcome.queued)
          failedInvitations = outcome.result.failedInvitations
      }
      toast(
        failedInvitations.length > 0
          ? draftMode === 'assign'
            ? tr(
                'Assigned, but the invitation email could not be sent. Resend it from Assigned by me.',
              )
            : tr(
                'Created, but an invitation email could not be sent. Open Share to resend.',
              )
          : draftMode === 'assign'
            ? awaitingResponse
              ? tr('Sent. It starts once they accept.')
              : tr('Assigned')
            : savedMessage,
        failedInvitations.length > 0 ? 'danger' : 'neutral',
      )
      finish(destination)
    } catch (err) {
      showFailure(err)
    }
  }

  /** Show a failed save or delete in the form, or as a toast once the form is closed. */
  function showFailure(failure: unknown) {
    const message = extractErrorMessage(failure)
    if (!showing.current) toast(message, 'danger')
    // If it is still here its edits are intact; re-arm the guard the departure disabled.
    setLeaving(false)
    setError(message)
  }

  async function onDelete() {
    if (!id) return
    setLeaving(true)
    try {
      await sendOrQueue(queryClient, id, remove.mutateAsync)
      toast(tr(assignedToMe ? 'Assignment declined' : 'Deleted'), 'neutral')
      finish('/')
    } catch (err) {
      showFailure(err)
    }
  }

  /**
   * What this reminder's current firing has ticked off, for the checklist rows to
   * report. Read-only, and absent unless there is a firing to read it from.
   *
   * Ticks belong to the *occurrence*, never to the reminder
   * (docs/notification-behavior.md §1a), so there is nothing to show while
   * creating a reminder or editing one that is merely scheduled. Occurrences are
   * also independent (§4): a checklist can have several unconfirmed at once, each
   * with its own ticks, and merging them would invent a state no firing is in, so
   * this takes the one the user is most likely acting on, in the same order the
   * lists use.
   */
  const todoFiring = useMemo(() => {
    if (!id || form.type !== 'TODO') return undefined
    return (active.data ?? [])
      .filter((o) => o.reminderId === id)
      .sort(compareFirings)[0]
  }, [active.data, id, form.type])
  // A note has no firing, so its ticks live on the reminder itself
  // (docs/notification-behavior.md §7): the one case where the definition holds them.
  //
  // Judged by what is *saved*, not by the draft: the server rejects a tick on anything
  // that is not already a note, so keying this off `form.when` would offer a checkbox
  // that 400s the moment someone switches When to Never and ticks before saving.
  const noteTicks =
    id && form.type === 'TODO' && existing && isNoteReminder(existing)
      ? existing
      : undefined
  const todoCheckedItemIds =
    todoFiring?.checkedItemIds ?? noteTicks?.checkedItemIds

  /**
   * Ticking from the editor writes the same object the card's checkbox writes (the
   * firing, or a note's own reminder row) and lands immediately rather than on Save.
   * Absent when there is nothing to tick, which is what hides the column.
   */
  const onToggleTodo = todoFiring
    ? (itemId: string, checked: boolean) =>
        checkOccurrenceItem.mutate({
          id: todoFiring.id,
          arg: { itemId, checked },
        })
    : noteTicks
      ? (itemId: string, checked: boolean) =>
          checkNoteItem.mutate({ id: noteTicks.id, arg: { itemId, checked } })
      : undefined

  const busy =
    create.isPending || createAssignment.isPending || update.isPending
  // Driven purely by the toggle now that `none` and `never` are real saved states:
  // editing an unscheduled reminder (or a note) must keep showing it as what it is
  // (and offer to give it a schedule) instead of forcing the date/time controls
  // open.
  const showSchedule = form.when === 'scheduled'
  // Reminders and notes are separate things that never convert into each other,
  // so an existing item's kind is fixed by what it was created as.
  const noteMode = existing ? isNoteReminder(existing) : variant === 'note'
  // The local browser preview cannot interpret the owner's recurring calendar
  // through DST. Recipients see the server's saved next instant instead.
  const fireSummaryText = shared
    ? null
    : fireSummary(previewInput(form), timeFormat, new Date(), scheduleZone)
  // Caught here rather than left to the server: saving offline queues the mutation
  // and navigates away, so a rejection would surface much later as a stray toast.
  const missingTodoItems = todoNeedsItems(form)
  const shareButtonCount = id
    ? (existing?.shareCount ?? 0) + (existing?.invitationCount ?? 0)
    : draftShares.length

  if (id && !existing) {
    return (
      <Typography level="body-sm">
        {reminders.isLoading || received.isLoading
          ? tr('Loading…')
          : tr('Reminder not found or you do not have edit access.')}
      </Typography>
    )
  }

  const detailsTab = (
    <DetailsTab
      form={form}
      set={set}
      forNote={noteMode}
      autoFocusTitle={!id}
      todoCheckedItemIds={todoCheckedItemIds}
      onToggleTodo={onToggleTodo}
      onTypeChange={setType}
      onMedicationChange={setMedication}
      onAddMedication={() =>
        setForm((prev) => ({
          ...prev,
          medications: [...prev.medications, emptyMedication()],
        }))
      }
      onRemoveMedication={(index) =>
        setForm((prev) => ({
          ...prev,
          medications: prev.medications.filter((_m, i) => i !== index),
        }))
      }
      onTodoChange={setTodo}
      onInsertTodo={insertTodo}
      onMoveTodo={moveTodo}
      onRemoveTodo={(index) =>
        setForm((prev) => ({
          ...prev,
          todos: prev.todos.filter((_t, i) => i !== index),
        }))
      }
    />
  )

  return (
    <form onSubmit={onSubmit}>
      <Sheet
        variant="outlined"
        sx={{
          p: onClose ? 0 : 2,
          border: onClose ? 'none' : undefined,
          borderRadius: 'md',
          bgcolor: onClose ? 'transparent' : 'background.surface',
        }}
      >
        <Stack spacing={2}>
          <Typography level="title-lg">
            {noteMode
              ? id
                ? tr('Edit note')
                : tr('New note')
              : id
                ? tr('Edit reminder')
                : tr('New reminder')}
          </Typography>
          {shared && (
            <Typography level="body-sm">
              <Trans
                i18nKey={
                  'Shared by <v0/>. Recurring times are set in <v1/>;<v2/>'
                }
                components={{
                  v0: <>{shared.ownerName}</>,
                  v1: <>{shared.ownerTimeZone}</>,
                  v2: (
                    <>
                      {shared.nextScheduledFor
                        ? tr(
                            ' Your next notification is {{time}} in your time zone.',
                            {
                              time: formatWhen(
                                shared.nextScheduledFor,
                                timeFormat,
                              ),
                            },
                          )
                        : tr(' You will see notifications in your time zone.')}
                    </>
                  ),
                }}
              />
            </Typography>
          )}
          {assignedToMe && (
            <Typography level="body-sm">
              <Trans
                i18nKey={
                  'Assigned by <v0/>. You can edit, finish, snooze, or decline this reminder.'
                }
                components={{ v0: <>{assignedToMe.creatorName}</> }}
              />
            </Typography>
          )}
          {error && <Alert color="danger">{error}</Alert>}
          {!leaving && existing && expectedUpdatedAt !== existing.updatedAt && (
            <Alert
              color="warning"
              endDecorator={
                <Button
                  size="sm"
                  variant="outlined"
                  color="warning"
                  onClick={() => {
                    const latest = fromReminder(existing, scheduleZone)
                    setForm(latest)
                    setOriginal(latest)
                    setExpectedUpdatedAt(existing.updatedAt)
                    setError(null)
                  }}
                >
                  {tr('Load latest')}
                </Button>
              }
            >
              {tr(
                'This reminder has changed. Your draft is kept here. Load latest replaces your draft with the saved version.',
              )}
            </Alert>
          )}

          {noteMode ? (
            // A note is only its content: no schedule, notification or
            // escalation tabs to wade past.
            detailsTab
          ) : (
            <Tabs
              defaultValue="details"
              sx={{ bgcolor: 'transparent', minWidth: 0 }}
            >
              <TabList
                disableUnderline
                sx={{
                  gap: 1,
                  overflowX: 'auto',
                  overflowY: 'hidden',
                  maxWidth: '100%',
                  borderRadius: 0,
                  borderBottom: '1px solid',
                  borderColor: 'divider',
                  [`& .${tabClasses.root}`]: {
                    // Labels retain their natural width. Long translations scroll within
                    // this tab row instead of overlapping adjacent labels or shrinking words.
                    flex: '1 0 auto',
                    whiteSpace: 'nowrap',
                    px: 1,
                    py: 1.25,
                    minHeight: 48, // comfortable touch target
                    fontSize: 'sm',
                    fontWeight: 'md',
                    color: 'text.tertiary',
                    bgcolor: 'transparent',
                    // Only a bottom edge; kill the default all-sides border so the
                    // active color can't paint a full box.
                    border: 'none',
                    borderBottom: '2px solid transparent',
                    marginBottom: '-1px',
                    borderRadius: 0,
                    // No focus/selected box; the bottom underline is the only indicator.
                    '&:focus, &:focus-visible': { outline: 'none' },
                    '&:hover': {
                      bgcolor: 'transparent',
                      color: 'primary.plainColor',
                    },
                    [`&.${tabClasses.selected}`]: {
                      color: 'primary.plainColor',
                      fontWeight: 'lg',
                      borderBottomColor: 'primary.500',
                      bgcolor: 'transparent',
                    },
                  },
                }}
              >
                <Tab value="details" disableIndicator>
                  {tr('Details')}
                </Tab>
                <Tab value="schedule" disableIndicator>
                  {tr('Schedule')}
                </Tab>
                <Tab value="nagging" disableIndicator>
                  {tr('Notifications')}
                </Tab>
                <Tab value="escalation" disableIndicator>
                  {tr('Escalation')}
                </Tab>
              </TabList>

              <TabPanel value="details" keepMounted>
                {detailsTab}
              </TabPanel>

              <TabPanel value="schedule" keepMounted>
                <ScheduleTab
                  form={form}
                  set={set}
                  onKindChange={setKind}
                  isEditing={Boolean(id)}
                  // A shared reminder's times are its owner's and an assigned
                  // one's the assignee's; both say so elsewhere in the editor.
                  inAccountZone={
                    !shared && (Boolean(id) || draftMode !== 'assign')
                  }
                />
              </TabPanel>

              <TabPanel value="nagging" keepMounted>
                <NotificationsTab
                  form={form}
                  set={set}
                  // An assignee's Done follows their own account default, so
                  // there is nothing here for the person assigning to choose.
                  ownsDone={Boolean(id) || draftMode !== 'assign'}
                />
              </TabPanel>

              <TabPanel value="escalation" keepMounted>
                <EscalationTab form={form} set={set} />
              </TabPanel>
            </Tabs>
          )}

          {/* A note has no schedule summary below, so no divider is needed
              above the pinned actions' own border. */}
          {!noteMode && <Divider />}
          {showScheduleEnabled(form, existing, new Date(), scheduleZone) && (
            <FormControl
              orientation="horizontal"
              sx={{ justifyContent: 'space-between' }}
            >
              <FormLabel>{tr('Schedule enabled')}</FormLabel>
              <Switch
                checked={form.active}
                onChange={(e) => set('active', e.target.checked)}
              />
            </FormControl>
          )}

          {missingTodoItems ? (
            <Alert color="warning" variant="soft" size="sm">
              {noteMode
                ? tr('Add at least one checklist item.')
                : tr('Add at least one checklist item on the Details tab.')}
            </Alert>
          ) : noteMode ? null : !id && draftMode === 'assign' ? (
            <Alert color="primary" variant="soft" size="sm">
              {tr(
                'The assignee receives this reminder on their own schedule and in their local time zone. You can track its firings in Assigned by me.',
              )}
            </Alert>
          ) : hasConsumedOneTimeSchedule(
              form,
              existing,
              new Date(),
              scheduleZone,
            ) ? (
            <Alert color="neutral" variant="soft" size="sm">
              {tr(
                'This one-time reminder has already notified you. Use History to undo Done, or change the schedule to notify again.',
              )}
            </Alert>
          ) : showSchedule && !form.active ? (
            <Alert color="neutral" variant="soft" size="sm">
              {tr(
                'Schedule paused, no future notifications until enabled. Current firings still need Done.',
              )}
            </Alert>
          ) : !showSchedule ? (
            // An unscheduled reminder fires once, on creation, so this is a promise
            // when creating one and a statement of history when editing one.
            <Alert color={id ? 'neutral' : 'primary'} variant="soft" size="sm">
              {id
                ? tr(
                    'Already notified you when you created it, nothing more scheduled.',
                  )
                : tr('Notifies you right away')}
            </Alert>
          ) : shared && showSchedule ? (
            <Alert color="primary" variant="soft" size="sm">
              {tr(
                'Schedule changes will notify everyone at the same instant. The next time shown above reflects the saved schedule.',
              )}
            </Alert>
          ) : fireSummaryText ? (
            <Alert color="primary" variant="soft" size="sm">
              {fireSummaryText}
            </Alert>
          ) : (
            <Alert color="warning" variant="soft" size="sm">
              {tr('No upcoming notification, check the date and time.')}
            </Alert>
          )}

          {/* The actions. In the reminder dialog they stay pinned to the bottom of
              its scrolling body, like the reading dialog's footer, so Save, Cancel
              and Delete stay in view however long the form gets: in Portuguese
              the row wraps to two lines at the flyout's width and pushed Delete
              below the dialog's edge. Each button keeps its label on one line
              and the row wraps between buttons. The marker lets the dialog keep
              a focused field above this row (lib/focusedField.ts); while the
              keyboard is up the row is not pinned, since a landscape phone then
              has room for only one of them. */}
          <Stack
            spacing={0.5}
            {...(pinActions ? { [PINNED_FOOTER_ATTRIBUTE]: '' } : {})}
            sx={
              pinActions
                ? {
                    position: 'sticky',
                    // The scroll box's 4px shadow gutter (ReminderDialogs).
                    bottom: -4,
                    zIndex: 1,
                    mx: -0.5,
                    px: 0.5,
                    pt: 1.5,
                    pb: 0.5,
                    bgcolor: 'background.surface',
                    borderTop: '1px solid',
                    borderColor: 'divider',
                  }
                : undefined
            }
          >
            <Stack
              direction="row"
              spacing={1}
              useFlexGap
              flexWrap="wrap"
              sx={{ '& > *': { whiteSpace: 'nowrap' } }}
            >
              {!assignedToMe && (
                <Button
                  type="button"
                  variant="outlined"
                  size="sm"
                  startDecorator={<ShareIcon />}
                  endDecorator={
                    shareButtonCount > 0 ? (
                      <ShareCountChip count={shareButtonCount} />
                    ) : undefined
                  }
                  onClick={() => setShareOpen(true)}
                >
                  {tr('Share')}
                </Button>
              )}
              <Button
                type="submit"
                loading={busy}
                disabled={missingTodoItems}
                sx={{ flex: 1 }}
              >
                {id
                  ? tr('Save')
                  : draftMode === 'assign'
                    ? tr('Assign')
                    : tr('Create')}
              </Button>
              <Button
                variant="outlined"
                color="neutral"
                onClick={() => leaveFor('/')}
              >
                {tr('Cancel')}
              </Button>
            </Stack>
            {id && !shared && (
              <Button
                variant="plain"
                color="danger"
                size="sm"
                loading={remove.isPending}
                onClick={onDelete}
                sx={{ alignSelf: 'center' }}
              >
                {assignedToMe
                  ? tr('Decline assignment')
                  : noteMode
                    ? tr('Delete note')
                    : tr('Delete reminder')}
              </Button>
            )}
          </Stack>
        </Stack>
      </Sheet>
      <ClearPendingDialog
        open={clearPrompt !== null}
        onCancel={() => setClearPrompt(null)}
        onKeep={() => {
          setClearPrompt(null)
          void save([])
        }}
        onClear={() => {
          const firings = clearPrompt ?? []
          setClearPrompt(null)
          void save(firings)
        }}
      />
      <DiscardChangesDialog
        open={discardTo !== null}
        onKeepEditing={() => setDiscardTo(null)}
        onDiscard={() => {
          const to = discardTo ?? '/'
          setDiscardTo(null)
          setLeaving(true)
          if (to === '__close__') closeForm()
          else navigate(to)
        }}
      />
      {!assignedToMe && (
        <ReminderSharing
          open={shareOpen}
          onClose={() => setShareOpen(false)}
          reminderId={id}
          onLeave={() => {
            setLeaving(true)
            if (onFinished) onFinished('/')
            else navigate('/')
          }}
          draftShares={draftShares}
          onDraftSharesChange={setDraftShares}
          subject={noteMode ? 'note' : 'reminder'}
          draftMode={draftMode}
          onDraftModeChange={setDraftMode}
          draftAssignee={draftAssignee}
          onDraftAssigneeChange={setDraftAssignee}
        />
      )}
    </form>
  )
}
