/**
 * The reminder fields an assistant sends, and their translation into the
 * shared `reminderInputSchema` the app itself uses.
 *
 * The agent-facing shape is deliberately smaller and plainer than the editor's:
 * a checklist is a list of texts (ids are kept or minted here), medications are
 * a list, the schedule offers only current kinds, and sounds, Android shade
 * prominence and email escalation are not offered (email escalation would let an
 * assistant send mail to a third party). The final check is always the shared
 * schema, so an assistant can never store what the editor could not.
 */
import crypto from 'node:crypto'
import { z } from 'zod'
import {
  medicationDataSchema,
  medicationList,
  noReminderSounds,
  persistenceLevelSchema,
  reminderInputSchema,
  reminderTypeSchema,
  todoItems,
  type Reminder,
  type TodoItem,
  type TypeData,
} from '@persistent/shared'
import { badRequest } from '../http-error.js'
import type { MedicationAccess } from './medication-policy.js'
import type { ParsedReminderInput } from '../reminder-operations/reminder-writes.js'

/** Schedule kinds offered to assistants (the legacy kinds are read, never written). */
const agentScheduleKinds = [
  'none',
  'never',
  'once',
  'daily',
  'weekly',
  'monthly',
  'yearly',
] as const

/** The schedule an assistant sends. */
export const agentScheduleSchema = z
  .object({
    kind: z
      .enum(agentScheduleKinds)
      .describe(
        'none: remind once, right now, with no time. never: a note that never reminds. once: on startDate at each time. daily/weekly/monthly/yearly: repeating, every `every` days/weeks/months/years from startDate.',
      ),
    timesOfDay: z
      .array(z.string())
      .default([])
      .describe(
        '24-hour "HH:mm" times in the reminder\'s `scheduleTimeZone` (the user\'s own zone for a new reminder). Required for every kind except none and never, which must have none.',
      ),
    daysOfWeek: z
      .array(z.number().int().min(0).max(6))
      .optional()
      .describe('weekly only: 0 = Sunday … 6 = Saturday.'),
    daysOfMonth: z
      .array(z.number().int().min(1).max(31))
      .optional()
      .describe(
        'monthly only: calendar days. A day a month lacks (31 in April) is skipped that month.',
      ),
    lastDayOfMonth: z
      .boolean()
      .optional()
      .describe('monthly only: also on the last day of each month.'),
    every: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe('Repeat every N days/weeks/months/years; omit for 1.'),
    skipWeekends: z
      .boolean()
      .optional()
      .describe('daily only: skip Saturday and Sunday.'),
  })
  .describe('When the reminder fires.')

/** Fields shared by create and update. All optional on update. */
export const agentReminderFields = {
  title: z.string().describe('Short title shown on the notification.'),
  details: z
    .string()
    .nullable()
    .describe('Longer text shown with the reminder; null clears it.'),
  type: reminderTypeSchema.describe(
    'NONE: plain reminder. TODO: a checklist (give `checklist`). MEDICATION: medicines to take (give `medications`).',
  ),
  checklist: z
    .array(
      z.object({
        id: z
          .string()
          .optional()
          .describe(
            'Keep an existing item by its id (from get_reminder); omit for a new item.',
          ),
        text: z.string(),
      }),
    )
    .describe(
      'TODO only: the complete checklist in order. On update it replaces the whole list; items without an id are new.',
    ),
  medications: z
    .array(medicationDataSchema)
    .describe(
      'MEDICATION only: the medicines taken together, each with name and optional quantity and unit.',
    ),
  schedule: agentScheduleSchema,
  startDate: z
    .string()
    .describe(
      "YYYY-MM-DD in the reminder's `scheduleTimeZone` (the user's own zone for a new reminder); defaults to today on create.",
    ),
  endDate: z
    .string()
    .nullable()
    .describe('YYYY-MM-DD last day it may fire, or null for no end.'),
  persistence: persistenceLevelSchema.describe(
    'PERSISTENT: a notification that keeps nagging until done (default). ALARM: rings like an alarm until done; needs a schedule other than none.',
  ),
  escalateAfterMinutes: z
    .number()
    .int()
    .min(1)
    .nullable()
    .describe(
      'PERSISTENT with a schedule other than none only: turn an ignored notification into an alarm after this many minutes; null for never.',
    ),
} as const

/** The reminder types offered where medication reminders are not. */
const typesWithoutMedication = reminderTypeSchema.exclude(['MEDICATION'])

/** The reminder types this assistant may use, for a filter or a field. */
export function agentTypeSchema({ medicationReminders }: MedicationAccess) {
  return medicationReminders ? reminderTypeSchema : typesWithoutMedication
}

/** The reminder type as a create or update field for this assistant. */
export function agentTypeField(access: MedicationAccess) {
  return access.medicationReminders
    ? agentReminderFields.type
    : agentTypeSchema(access).describe(
        'NONE: plain reminder. TODO: a checklist (give `checklist`).',
      )
}

/**
 * The optional `medications` input, to spread into a tool's schema. Where
 * medication reminders are not allowed the field does not exist at all, so the
 * assistant is never asked for a medicine.
 */
export function agentMedicationsInput(access: MedicationAccess) {
  const input = { medications: agentReminderFields.medications.optional() }
  // The field is optional, so handlers already cope without it: leaving it out
  // keeps this type true of what they receive.
  return access.medicationReminders ? input : ({} as typeof input)
}

/** A new item id, unique within one checklist. */
function newItemId(): string {
  return crypto.randomBytes(6).toString('base64url')
}

/** Build checklist items from texts, keeping the ids the assistant passed back. */
function toItems(
  checklist: ReadonlyArray<{ id?: string; text: string }>,
  existing: readonly TodoItem[],
): TodoItem[] {
  const known = new Set(existing.map((item) => item.id))
  const used = new Set<string>()
  return checklist.map((entry) => {
    const id =
      entry.id && known.has(entry.id) && !used.has(entry.id)
        ? entry.id
        : newItemId()
    used.add(id)
    return { id, text: entry.text }
  })
}

/** What an assistant may change; every field optional (absent = unchanged). */
export type AgentReminderChanges = {
  [K in keyof typeof agentReminderFields]?: z.output<
    (typeof agentReminderFields)[K]
  >
}

/**
 * Apply an assistant's changes on top of a base definition (the current reminder
 * on update, defaults on create) and validate the result with the shared schema.
 *
 * @throws 400 naming the first invalid field, in the shared schema's words.
 */
export function toReminderInput(
  base: Pick<
    Reminder,
    | 'title'
    | 'details'
    | 'type'
    | 'typeData'
    | 'schedule'
    | 'persistence'
    | 'soundIntervalSeconds'
    | 'sounds'
    | 'shadeProminence'
    | 'escalateAfterMinutes'
    | 'escalateAtTime'
    | 'escalateEmail'
    | 'escalateEmailMessage'
    | 'escalateEmailAfterMinutes'
    | 'active'
    | 'startDate'
    | 'endDate'
  >,
  changes: AgentReminderChanges,
): ParsedReminderInput {
  const type = changes.type ?? base.type
  let typeData: TypeData = { ...(base.typeData ?? {}) }
  if (changes.checklist) {
    typeData = {
      ...typeData,
      items: toItems(changes.checklist, todoItems(typeData)),
    }
  }
  if (changes.medications) {
    typeData = { ...typeData, medications: changes.medications }
  }
  if (type === 'MEDICATION' && medicationList(typeData).length === 0) {
    throw badRequest(
      'A MEDICATION reminder needs at least one entry in `medications`.',
    )
  }

  const schedule = changes.schedule
    ? { ...changes.schedule, timesOfDay: changes.schedule.timesOfDay ?? [] }
    : base.schedule

  const candidate = {
    title: changes.title ?? base.title,
    details: changes.details !== undefined ? changes.details : base.details,
    type,
    typeData,
    schedule,
    persistence: changes.persistence ?? base.persistence,
    soundIntervalSeconds: base.soundIntervalSeconds,
    sounds: base.sounds,
    shadeProminence: base.shadeProminence,
    escalateAfterMinutes:
      changes.escalateAfterMinutes !== undefined
        ? changes.escalateAfterMinutes
        : base.escalateAfterMinutes,
    escalateAtTime: base.escalateAtTime,
    escalateEmail: base.escalateEmail,
    escalateEmailMessage: base.escalateEmailMessage,
    escalateEmailAfterMinutes: base.escalateEmailAfterMinutes,
    active: base.active,
    startDate: changes.startDate ?? base.startDate,
    endDate: changes.endDate !== undefined ? changes.endDate : base.endDate,
  }
  // An alarm already rings until done, so a time-based escalation is dropped when
  // an assistant switches to ALARM rather than refused.
  if (candidate.persistence === 'ALARM') {
    candidate.escalateAfterMinutes = null
    candidate.escalateAtTime = null
  }
  // A reminder with no due date can be neither an alarm nor escalate. What it
  // carried over from a schedule the assistant just removed is dropped; what the
  // assistant asked for in this call is left for the shared schema to refuse.
  if (schedule.kind === 'none') {
    if (changes.persistence === undefined) candidate.persistence = 'PERSISTENT'
    if (changes.escalateAfterMinutes === undefined) {
      candidate.escalateAfterMinutes = null
      candidate.escalateAtTime = null
    }
    candidate.escalateEmail = null
    candidate.escalateEmailMessage = null
    candidate.escalateEmailAfterMinutes = null
  }

  const parsed = reminderInputSchema.safeParse(candidate)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const field = issue?.path.join('.') || 'reminder'
    throw badRequest(`Invalid ${field}: ${issue?.message ?? 'not accepted.'}`)
  }
  return parsed.data
}

/** The base a new reminder starts from before the assistant's fields apply. */
export function newReminderBase(
  startDate: string,
): Parameters<typeof toReminderInput>[0] {
  return {
    title: '',
    details: null,
    type: 'NONE',
    typeData: {},
    schedule: { kind: 'none', timesOfDay: [] },
    persistence: 'PERSISTENT',
    soundIntervalSeconds: null,
    sounds: noReminderSounds(),
    shadeProminence: 'INHERIT',
    escalateAfterMinutes: null,
    escalateAtTime: null,
    escalateEmail: null,
    escalateEmailMessage: null,
    escalateEmailAfterMinutes: null,
    active: true,
    startDate,
    endDate: null,
  }
}
