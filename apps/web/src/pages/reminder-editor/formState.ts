/**
 * The reminder editor's form state and its two conversions: `fromReminder`
 * (saved reminder -> editable fields) and `toInput` (editable fields -> the
 * ReminderInput the API takes).
 *
 * The form is deliberately wider than the DTO: it keeps every type's fields
 * (medications, checklist items) and every schedule kind's fields alive at once,
 * so switching type or repeat doesn't discard what the user already typed. The
 * conversions are where that collapses down to just the fields the chosen type
 * and kind actually use.
 */
import type {
  PersistenceLevel,
  Reminder,
  ReminderInput,
  ReminderSounds,
  ReminderType,
  Schedule,
  ScheduleKind,
  ShadeProminence,
} from '@persistent/shared'
import {
  everyMaxFor,
  isTimeless,
  noReminderSounds,
  scheduleTransition,
  todoItems,
} from '@persistent/shared'
import {
  immediateSchedule,
  localCalendarDate,
  localTimeOfDay,
} from '../../lib/immediate-schedule.js'
import { newTodoItemId } from '../../lib/todoItemId.js'
import { firstDayOfWeek } from '../../lib/dateGroups.js'
import type { SchedulePreviewInput } from '../../lib/schedule-preview.js'

export interface MedicationRow {
  name: string
  unit: string
  quantity: string
}

export function emptyMedication(): MedicationRow {
  return { name: '', unit: '', quantity: '' }
}

export interface TodoRow {
  /** Stable id, minted by `newTodoItemId` and kept for the life of the item. */
  id: string
  text: string
}

export function emptyTodo(): TodoRow {
  // Ids are minted once and carried through `fromReminder`/`toInput` untouched, so
  // renaming or reordering a row can't move a firing's tick onto another item.
  return { id: newTodoItemId(), text: '' }
}

export interface FormState {
  title: string
  details: string
  type: ReminderType
  medications: MedicationRow[]
  todos: TodoRow[]
  /**
   * The Schedule tab's When setting, the three answers to "when does this fire?":
   * - `now` (schedule kind `none`): one firing, on creation, then never again.
   * - `never` (schedule kind `never`): a note. It never fires at all.
   * - `scheduled`: a real schedule; `kind` and the fields below say which.
   *
   * All three are real saved states rather than UI modes, so each round-trips
   * through the editor as itself (see `fromReminder`). Held separately from `kind`
   * so that leaving and re-entering `scheduled` restores the repeat the user had
   * picked instead of resetting it.
   */
  when: 'now' | 'never' | 'scheduled'
  kind: ScheduleKind
  timesOfDay: string[]
  daysOfWeek: number[]
  daysOfMonth: number[]
  lastDayOfMonth: boolean
  /**
   * The Repeat row's "every N" count for daily, weekly, monthly and yearly, as
   * typed. Saved only when above 1, so an unchanged reminder keeps its exact shape.
   */
  every: string
  /**
   * First day of the week for every-N-weeks (0 = Sunday). A new reminder takes
   * the locale's; a saved one keeps the week start it was created with.
   */
  weekStart: number
  skipWeekends: boolean
  persistence: PersistenceLevel
  soundIntervalMinutes: number
  /** This reminder's own tones; each null leaves that one to the device's setting. */
  sounds: ReminderSounds
  shadeProminence: ShadeProminence
  /** This person's own Done asks to be confirmed (`Reminder.confirmDone`). */
  confirmDone: boolean
  escalate: boolean
  escalateMode: 'after' | 'at'
  escalateAfterMinutes: string
  escalateAtTime: string
  escalateEmailEnabled: boolean
  escalateEmail: string
  escalateEmailMessage: string
  escalateEmailAfterMinutes: string
  startDate: string
  endDate: string
  active: boolean
}

// New reminders default to no repeat; medications repeat daily (the common case).
export function defaultKindForType(type: ReminderType): ScheduleKind {
  return type === 'MEDICATION' ? 'daily' : 'once'
}

/**
 * A blank form. `note` starts it as a note (When "never"), for the note editor;
 * everything else still defaults so the form stays one shape for both.
 * `confirmDone` is the account's default for new reminders (Settings > Reminders).
 * `timeZone` is the account's: the default date and time are "now" on its clock,
 * which is the clock the schedule will be read on.
 */
export function emptyForm({
  note = false,
  confirmDone = true,
  timeZone,
}: {
  note?: boolean
  confirmDone?: boolean
  timeZone?: string
} = {}): FormState {
  const now = new Date()
  return {
    title: '',
    details: '',
    type: 'NONE',
    medications: [emptyMedication()],
    todos: [emptyTodo()],
    // New reminders start unscheduled; the common case is "remind me about this",
    // not "remind me at a time". Picking Schedule reveals the date/time controls.
    when: note ? 'never' : 'now',
    kind: defaultKindForType('NONE'),
    timesOfDay: [localTimeOfDay(now, timeZone)],
    daysOfWeek: [1, 2, 3, 4, 5],
    // The 1st is the day people mean by "monthly" far more often than any other.
    daysOfMonth: [1],
    lastDayOfMonth: false,
    every: '1',
    weekStart: firstDayOfWeek(),
    skipWeekends: false,
    persistence: 'PERSISTENT',
    soundIntervalMinutes: 0, // 0 = sound once (no re-sound)
    sounds: noReminderSounds(),
    shadeProminence: 'INHERIT',
    confirmDone,
    escalate: false,
    escalateMode: 'after',
    escalateAfterMinutes: '15',
    escalateAtTime: '09:00',
    escalateEmailEnabled: false,
    escalateEmail: '',
    escalateEmailMessage: '',
    escalateEmailAfterMinutes: '60',
    startDate: localCalendarDate(now, timeZone),
    endDate: '',
    active: true,
  }
}

/** The non-blank checklist rows: the only ones that get saved. */
export function filledTodos(form: FormState): TodoRow[] {
  return form.todos.filter((item) => item.text.trim() !== '')
}

/** A TODO reminder needs at least one item; the editor blocks saving without one. */
export function todoNeedsItems(form: FormState): boolean {
  return form.type === 'TODO' && filledTodos(form).length === 0
}

/**
 * Whether the form differs from the state it was opened in: the question behind
 * "discard your changes?".
 *
 * Compared against the *saved* input rather than the whole form, so the fields the
 * form keeps alive but doesn't save can't raise a false alarm: switching type to
 * Checklist and back leaves the typed medication rows sitting in state, and
 * flipping Repeat around leaves `daysOfWeek` populated for a schedule that no
 * longer uses it. Neither would change what gets written, so neither is a change
 * worth stopping the user over. `toInput` is the same collapse `onSubmit` uses, so
 * "dirty" means exactly "saving now would store something different".
 */
export function isFormDirty(original: FormState, current: FormState): boolean {
  return JSON.stringify(toInput(original)) !== JSON.stringify(toInput(current))
}

/**
 * Whether saving this edit should offer to clear the reminder's pending firings
 * (GitHub issue #40): the schedule changed and stays a real schedule. Not when the
 * edit retires them anyway (`scheduleTransition`), and not when it takes the
 * schedule away: the server then keeps the pending firing as the reminder's only
 * one (`ensureUnscheduledFiring` declines a second), so clearing it would end the
 * reminder rather than move it.
 */
export function offersToClearPending(
  original: FormState,
  current: FormState,
): boolean {
  if (!isScheduleEdited(original, current)) return false
  const before = toInput(original).schedule.kind
  const after = toInput(current).schedule.kind
  if (isTimeless(after)) return false
  return scheduleTransition(before, after) === null
}

/** Whether the edit changes when the reminder fires: its schedule or its date window. */
export function isScheduleEdited(
  original: FormState,
  current: FormState,
): boolean {
  const when = (form: FormState) => {
    const { schedule, startDate, endDate } = toInput(form)
    return JSON.stringify({ schedule, startDate, endDate })
  }
  return when(original) !== when(current)
}

/**
 * The typed "every N" count as the whole number that will be saved: at least 1,
 * and no more than the kind allows, so a stray 999 saves as the cap instead of
 * failing on the server. The field shows this value once it loses focus.
 */
export function everyCount(form: Pick<FormState, 'every' | 'kind'>): number {
  const count = Math.floor(Number(form.every))
  if (!Number.isFinite(count) || count < 1) return 1
  return Math.min(count, everyMaxFor(form.kind) ?? 1)
}

export function buildSchedule(form: FormState): Schedule {
  const every = everyCount(form)

  return {
    kind: form.kind,
    timesOfDay: form.timesOfDay,
    ...(form.kind === 'weekly' || form.kind === 'custom'
      ? { daysOfWeek: form.daysOfWeek }
      : {}),
    ...(form.kind === 'monthly'
      ? {
          daysOfMonth: [...form.daysOfMonth].sort((a, b) => a - b),
          lastDayOfMonth: form.lastDayOfMonth,
        }
      : {}),
    // A count of 1 is the default, so it is left out: every reminder saved
    // before counts existed keeps exactly the shape it had.
    ...(every > 1 ? { every } : {}),
    // The week start only changes anything once weeks are skipped.
    ...(form.kind === 'weekly' && every > 1
      ? { weekStart: form.weekStart }
      : {}),
    ...(form.kind === 'daily' ? { skipWeekends: form.skipWeekends } : {}),
  }
}

/**
 * The Repeat choice a saved schedule opens as. The two legacy kinds have a
 * modern equivalent the editor saves instead: `interval` ("every N days") is
 * Daily with a count, and `custom` was always Weekly under another label. The
 * timeless kinds have no repeat, so they fall back to the type's default for
 * when the user switches to Schedule.
 */
function editorKind(kind: ScheduleKind, type: ReminderType): ScheduleKind {
  if (isTimeless(kind)) return defaultKindForType(type)
  if (kind === 'interval') return 'daily'
  if (kind === 'custom') return 'weekly'
  return kind
}

/** The shape `fireSummary` wants, so the editor's preview mirrors what will be saved. */
export function previewInput(form: FormState): SchedulePreviewInput {
  const schedule = buildSchedule(form)
  return {
    kind: form.kind,
    timesOfDay: form.timesOfDay,
    daysOfWeek: form.daysOfWeek,
    daysOfMonth: form.daysOfMonth,
    lastDayOfMonth: form.lastDayOfMonth,
    everyNDays: 1,
    every: schedule.every,
    weekStart: schedule.weekStart,
    skipWeekends: form.skipWeekends,
    startDate: form.startDate,
    endDate: form.endDate,
  }
}

/**
 * How the reminder will actually notify. A reminder with no due date ("Remind me
 * now") only ever nags as a notification: it cannot be an alarm or escalate, which
 * the shared schema enforces. The chosen values stay in form state, so giving it a
 * date and time again brings them back.
 */
export function effectivePersistence(form: FormState): PersistenceLevel {
  return form.when === 'now' ? 'PERSISTENT' : form.persistence
}

/** Escalation needs a firing someone can ignore at a time: no alarm, note or undated reminder. */
export function canEscalate(form: FormState): boolean {
  return effectivePersistence(form) !== 'ALARM' && form.when === 'scheduled'
}

/**
 * The request body the form saves as. `timeZone` is the account's, used only to
 * date an unscheduled reminder's record of when it was made.
 */
export function toInput(form: FormState, timeZone?: string): ReminderInput {
  // Only the chosen type's own fields are saved; a checklist typed and then
  // switched away from is dropped rather than shipped as dead weight in typeData.
  const typeData: Record<string, unknown> =
    form.type === 'MEDICATION'
      ? {
          medications: form.medications
            .map((m) => ({
              ...(m.name ? { name: m.name } : {}),
              ...(m.unit ? { unit: m.unit } : {}),
              ...(m.quantity ? { quantity: Number(m.quantity) } : {}),
            }))
            .filter((m) => Object.keys(m).length > 0),
        }
      : form.type === 'TODO'
        ? {
            items: filledTodos(form).map((item) => ({
              id: item.id,
              text: item.text.trim(),
            })),
          }
        : {}

  // "Remind me now": no date/time was picked, so materialize a one-shot at this
  // moment. Resolved here (at submit) rather than at form init so it reflects when
  // the user actually created it, and once for both fields so the date and time
  // can't straddle midnight.
  const immediate =
    form.when === 'now' ? immediateSchedule(new Date(), timeZone) : null
  const isNote = form.when === 'never'

  // A note never fires and an undated reminder has no deadline to miss, so neither
  // escalates: the shared schema rejects both outright. The values stay in form
  // state, so a reminder that later gains a schedule gets its escalation back.
  const escalates = canEscalate(form)
  const persistence = effectivePersistence(form)
  const escalating = form.escalate && escalates
  const emailing =
    escalates && form.escalateEmailEnabled && Boolean(form.escalateEmail.trim())

  return {
    title: form.title,
    // A checklist replaces the details textarea rather than sitting beside it, so
    // the list is the reminder's description and there is no separate details to
    // save. Kept in form state regardless, so switching type back restores what
    // was typed instead of blanking a field the user can't see.
    details: form.type === 'TODO' ? null : form.details || null,
    type: form.type,
    typeData,
    schedule: isNote
      ? { kind: 'never', timesOfDay: [] }
      : immediate
        ? immediate.schedule
        : buildSchedule(form),
    persistence,
    // Alarm rings continuously (no interval). Notification re-sounds every N
    // minutes; 0 = sound once.
    soundIntervalSeconds:
      persistence === 'PERSISTENT' && form.soundIntervalMinutes > 0
        ? form.soundIntervalMinutes * 60
        : null,
    sounds: form.sounds,
    shadeProminence: form.shadeProminence,
    confirmDone: form.confirmDone,
    // ALARM already rings continuously, so escalation doesn't apply there.
    escalateAfterMinutes:
      escalating && form.escalateMode === 'after'
        ? Number(form.escalateAfterMinutes) || 15
        : null,
    escalateAtTime:
      escalating && form.escalateMode === 'at' ? form.escalateAtTime : null,
    escalateEmail: emailing ? form.escalateEmail.trim() : null,
    escalateEmailMessage:
      emailing && form.escalateEmailMessage.trim()
        ? form.escalateEmailMessage.trim()
        : null,
    escalateEmailAfterMinutes: emailing
      ? Number(form.escalateEmailAfterMinutes) || 60
      : null,
    // Timeless states have no future schedule to pause. In particular, switching
    // a paused schedule to Remind now must still produce its immediate firing.
    active: form.when === 'scheduled' ? form.active : true,
    startDate: immediate ? immediate.startDate : form.startDate,
    // Only a real schedule has a window to close: for a note `startDate` is a bare
    // record of when it was saved, with no run of firings for an end date to stop.
    endDate: form.when === 'scheduled' ? form.endDate || null : null,
  }
}

/**
 * The form for an existing reminder. `timeZone` is the account's, which a
 * schedule without times of its own takes its default time from.
 */
export function fromReminder(reminder: Reminder, timeZone?: string): FormState {
  const schedule = reminder.schedule
  const data = reminder.typeData as {
    medications?: { name?: string; unit?: string; quantity?: number }[]
    name?: string
    unit?: string
    quantity?: number
  }
  // Prefer the medications array; fall back to a legacy single-medication row.
  const meds =
    data.medications && data.medications.length > 0
      ? data.medications
      : data.name || data.unit || data.quantity != null
        ? [{ name: data.name, unit: data.unit, quantity: data.quantity }]
        : []
  const medications: MedicationRow[] = (meds.length ? meds : [{}]).map((m) => ({
    name: m.name ?? '',
    unit: m.unit ?? '',
    quantity: m.quantity != null ? String(m.quantity) : '',
  }))
  // Saved ids are carried through untouched; re-minting them here would strand
  // the ticks on every occurrence currently working through this checklist.
  const saved = todoItems(reminder.typeData)
  const todos: TodoRow[] =
    saved.length > 0
      ? saved.map((item) => ({ id: item.id, text: item.text }))
      : [emptyTodo()]

  return {
    title: reminder.title,
    details: reminder.details ?? '',
    type: reminder.type,
    medications,
    todos,
    // `none` round-trips as unscheduled and `never` as a note; anything else has a
    // concrete schedule to edit. A timeless kind's own `kind`/times fall back to
    // sensible defaults, so switching it to Schedule lands on a usable form rather
    // than blanks.
    when:
      schedule.kind === 'none'
        ? 'now'
        : schedule.kind === 'never'
          ? 'never'
          : 'scheduled',
    kind: editorKind(schedule.kind, reminder.type),
    timesOfDay: schedule.timesOfDay.length
      ? schedule.timesOfDay
      : [localTimeOfDay(new Date(), timeZone)],
    daysOfWeek: schedule.daysOfWeek ?? [1, 2, 3, 4, 5],
    daysOfMonth: schedule.daysOfMonth?.length ? schedule.daysOfMonth : [1],
    lastDayOfMonth: schedule.lastDayOfMonth ?? false,
    every: String(
      schedule.kind === 'interval'
        ? (schedule.everyNDays ?? 1)
        : (schedule.every ?? 1),
    ),
    weekStart: schedule.weekStart ?? firstDayOfWeek(),
    skipWeekends: schedule.skipWeekends ?? false,
    persistence: reminder.persistence,
    soundIntervalMinutes:
      reminder.soundIntervalSeconds != null
        ? Math.max(1, Math.round(reminder.soundIntervalSeconds / 60))
        : 0,
    sounds: reminder.sounds,
    shadeProminence: reminder.shadeProminence,
    confirmDone: reminder.confirmDone,
    escalate:
      reminder.escalateAfterMinutes != null || reminder.escalateAtTime != null,
    escalateMode: reminder.escalateAtTime != null ? 'at' : 'after',
    escalateAfterMinutes:
      reminder.escalateAfterMinutes != null
        ? String(reminder.escalateAfterMinutes)
        : '15',
    escalateAtTime: reminder.escalateAtTime ?? '09:00',
    escalateEmailEnabled: reminder.escalateEmail != null,
    escalateEmail: reminder.escalateEmail ?? '',
    escalateEmailMessage: reminder.escalateEmailMessage ?? '',
    escalateEmailAfterMinutes:
      reminder.escalateEmailAfterMinutes != null
        ? String(reminder.escalateEmailAfterMinutes)
        : '60',
    startDate: reminder.startDate,
    endDate: reminder.endDate ?? '',
    active: reminder.active,
  }
}
