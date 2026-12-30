/**
 * MCP tools that change data. Each calls the same reminder operation the app's
 * own routes use, so access checks, persistence, live updates and device sync
 * behave exactly as when the user acts, including on reminders shared with or by
 * them. Each looks up the user's access first, so the result can say who else the
 * reminder involves. Completions and new reminders are attributed to the
 * assistant by name.
 */
import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { MAX_SNOOZE_MINUTES } from '@persistent/shared'
import { conflict, HttpError, notFound } from '../http-error.js'
import {
  checkNoteItem,
  createReminder,
  deleteReminder,
  updateReminder,
} from '../reminder-operations/reminder-writes.js'
import {
  acknowledgeOccurrence,
  checkOccurrenceItem,
  snoozeOccurrence,
  undoOccurrenceDone,
} from '../reminder-operations/occurrence-actions.js'
import {
  findReadableOccurrence,
  findReadableReminder,
} from '../reminder-operations/reminder-reads.js'
import {
  requireDeletable,
  requireFiringAccess,
  requireReminderAccess,
} from './access.js'
import { assertVisibleTo } from './medication-policy.js'
import {
  agentMedicationsInput,
  agentReminderFields,
  agentTypeField,
  newReminderBase,
  toReminderInput,
} from './reminder-input.js'
import { presentOccurrence, presentReminderSummary } from './present.js'
import { parseAgentTime, todayIn, userTimeZone } from './time.js'
import {
  assertWithinLimit,
  CREATES_PER_HOUR,
  runTool,
  ToolInputError,
  type ToolContext,
} from './tool-kit.js'

/**
 * Annotations for a write tool. Anything that changes or silences an existing
 * reminder is destructive, so clients ask before an assistant stops a nag; only
 * creating is not.
 */
function writeHints(title: string, destructive: boolean, idempotent: boolean) {
  return {
    title,
    readOnlyHint: false,
    destructiveHint: destructive,
    idempotentHint: idempotent,
    openWorldHint: false,
  } as const
}

/** Register the write tools on a server for one caller. */
export function registerWriteTools(
  server: McpServer,
  context: ToolContext,
): void {
  const { principal } = context
  const { userId, clientName } = principal

  server.registerTool(
    'create_reminder',
    {
      title: 'Create a reminder',
      description:
        "Create a reminder for the user. It nags until the user (or an assistant) marks it done. Times are in the user's time zone. A reminder with schedule kind none fires immediately. Shown in the app as added by this assistant.",
      inputSchema: {
        title: agentReminderFields.title,
        schedule: agentReminderFields.schedule,
        details: agentReminderFields.details.optional(),
        type: agentTypeField(principal).optional(),
        checklist: agentReminderFields.checklist.optional(),
        ...agentMedicationsInput(principal),
        startDate: agentReminderFields.startDate.optional(),
        endDate: agentReminderFields.endDate.optional(),
        persistence: agentReminderFields.persistence.optional(),
        escalateAfterMinutes:
          agentReminderFields.escalateAfterMinutes.optional(),
      },
      annotations: writeHints('Create a reminder', false, false),
    },
    async (input) =>
      runTool(context, 'create_reminder', 'write', async () => {
        const zone = await userTimeZone(userId)
        const definition = toReminderInput(
          newReminderBase(input.startDate ?? todayIn(zone)),
          input,
        )
        assertWithinLimit(
          context,
          'new reminders',
          CREATES_PER_HOUR,
          60 * 60_000,
        )
        const { reminder } = await createReminder(userId, definition, [], {
          createdByAgent: clientName,
        })
        return {
          created: presentReminderSummary(
            reminder,
            // Assistants cannot share on create, so it is the user's alone.
            {
              relation: 'owned',
              type: reminder.type,
              canDelete: true,
              scheduleTimeZone: zone,
            },
            zone,
          ),
          version: reminder.updatedAt,
        }
      }),
  )

  server.registerTool(
    'update_reminder',
    {
      title: 'Change a reminder',
      description:
        "Change fields of a reminder. Only the fields given change. A change to a reminder shared with or by the user changes it for everyone on it. Dates and times are in the reminder's `scheduleTimeZone`. Pass `version` from get_reminder; if the reminder changed since, the call is refused so you can re-read it. Changing the schedule replaces upcoming firings.",
      inputSchema: {
        reminderId: z.string(),
        version: z
          .string()
          .describe('The `version` get_reminder returned for this reminder.'),
        title: agentReminderFields.title.optional(),
        details: agentReminderFields.details.optional(),
        type: agentTypeField(principal).optional(),
        checklist: agentReminderFields.checklist.optional(),
        ...agentMedicationsInput(principal),
        schedule: agentReminderFields.schedule.optional(),
        startDate: agentReminderFields.startDate.optional(),
        endDate: agentReminderFields.endDate.optional(),
        persistence: agentReminderFields.persistence.optional(),
        escalateAfterMinutes:
          agentReminderFields.escalateAfterMinutes.optional(),
      },
      annotations: writeHints('Change a reminder', true, false),
    },
    async ({ reminderId, version, ...changes }) =>
      runTool(context, 'update_reminder', 'write', async () => {
        const access = await requireReminderAccess(principal, reminderId)
        const current = await findReadableReminder(userId, reminderId)
        if (!current) throw notFound('Reminder not found.')
        // Again on the row being changed: its type may have just changed.
        assertVisibleTo(principal, current.type)
        if (Number.isNaN(Date.parse(version))) {
          throw new ToolInputError(
            '`version` must be the value get_reminder returned for this reminder.',
          )
        }
        const definition = toReminderInput(current, changes)
        const reminder = await updateReminder(userId, reminderId, {
          ...definition,
          expectedUpdatedAt: version,
        }).then(
          (result) => result.reminder,
          (error: unknown) => {
            // A stale version is the one conflict an assistant fixes by re-reading.
            if (error instanceof HttpError && error.statusCode === 409) {
              throw new ToolInputError(
                'This reminder changed since you read it. Call get_reminder again and retry with the new version.',
              )
            }
            throw error
          },
        )
        const zone = await userTimeZone(userId)
        return {
          updated: presentReminderSummary(reminder, access, zone),
          version: reminder.updatedAt,
        }
      }),
  )

  server.registerTool(
    'delete_reminder',
    {
      title: 'Delete a reminder',
      description:
        'Permanently delete a reminder the user owns, with all its firings and history. If it is shared, everyone on it loses it; if it was assigned to the user, this declines the assignment. A reminder someone else shared with the user cannot be deleted. Cannot be undone; confirm with the user first.',
      inputSchema: { reminderId: z.string() },
      annotations: writeHints('Delete a reminder', true, true),
    },
    async ({ reminderId }) =>
      runTool(context, 'delete_reminder', 'write', async () => {
        await requireDeletable(principal, reminderId)
        await deleteReminder(userId, reminderId)
        return { deleted: reminderId }
      }),
  )

  server.registerTool(
    'complete_occurrence',
    {
      title: 'Mark a firing done',
      description:
        'Mark one nagging firing done, which stops it nagging on every device, for everyone the reminder is shared with. Only for firings that are already due (from list_needs_attention). The app shows it as completed by this assistant, and undo_complete reverses it.',
      inputSchema: { occurrenceId: z.string() },
      annotations: writeHints('Mark a firing done', true, true),
    },
    async ({ occurrenceId }) =>
      runTool(context, 'complete_occurrence', 'write', async () => {
        const access = await requireFiringAccess(principal, occurrenceId)
        const { occurrence } = await acknowledgeOccurrence(
          { userId, userAgent: `mcp (${clientName})`, agentName: clientName },
          occurrenceId,
        )
        const zone = await userTimeZone(userId)
        return { completed: presentOccurrence(occurrence, access, zone) }
      }),
  )

  server.registerTool(
    'undo_complete',
    {
      title: 'Undo a completion',
      description:
        'Reopen one completed firing so it nags again, for everyone the reminder is shared with. Use when a firing was marked done by mistake.',
      inputSchema: { occurrenceId: z.string() },
      annotations: writeHints('Undo a completion', true, false),
    },
    async ({ occurrenceId }) =>
      runTool(context, 'undo_complete', 'write', async () => {
        const access = await requireFiringAccess(principal, occurrenceId)
        const current = await findReadableOccurrence(userId, occurrenceId)
        if (!current) throw notFound('Firing not found.')
        if (current.status !== 'ACKNOWLEDGED' || !current.acknowledgedAt) {
          throw conflict(
            'This firing is not marked done, so there is nothing to undo.',
          )
        }
        const { occurrence } = await undoOccurrenceDone(userId, occurrenceId, {
          acknowledgedAt: current.acknowledgedAt,
        })
        const zone = await userTimeZone(userId)
        return { reopened: presentOccurrence(occurrence, access, zone) }
      }),
  )

  server.registerTool(
    'snooze_occurrence',
    {
      title: 'Snooze a firing',
      description:
        "Snooze one nagging firing for some minutes, or until a time (ISO instant, or local YYYY-MM-DDTHH:mm in the user's zone). It nags again afterwards. On a shared reminder this quiets it for the user only. A firing that is not nagging is returned unchanged.",
      inputSchema: {
        occurrenceId: z.string(),
        minutes: z.number().int().min(1).max(MAX_SNOOZE_MINUTES).optional(),
        until: z.string().optional(),
      },
      annotations: writeHints('Snooze a firing', true, true),
    },
    async ({ occurrenceId, minutes, until }) =>
      runTool(context, 'snooze_occurrence', 'write', async () => {
        if ((minutes === undefined) === (until === undefined)) {
          throw new ToolInputError('Give exactly one of `minutes` or `until`.')
        }
        const access = await requireFiringAccess(principal, occurrenceId)
        const zone = await userTimeZone(userId)
        const input =
          minutes !== undefined
            ? { minutes }
            : { until: parseAgentTime(until!, zone).toISOString() }
        const { occurrence } = await snoozeOccurrence(
          userId,
          occurrenceId,
          input,
        )
        return { snoozed: presentOccurrence(occurrence, access, zone) }
      }),
  )

  server.registerTool(
    'check_item',
    {
      title: 'Tick a checklist item',
      description:
        "Tick or untick one checklist item. For a scheduled checklist give the nagging firing's occurrenceId (ticks belong to that firing); for a note give its reminderId. Everyone on a shared reminder sees the tick. Ticking every item does not mark the firing done; use complete_occurrence for that.",
      inputSchema: {
        occurrenceId: z.string().optional(),
        reminderId: z.string().optional(),
        itemId: z
          .string()
          .describe('The item id from get_reminder or the firing.'),
        checked: z.boolean().default(true),
      },
      annotations: writeHints('Tick a checklist item', true, true),
    },
    async ({ occurrenceId, reminderId, itemId, checked }) =>
      runTool(context, 'check_item', 'write', async () => {
        if ((occurrenceId === undefined) === (reminderId === undefined)) {
          throw new ToolInputError(
            'Give exactly one of `occurrenceId` (a scheduled checklist) or `reminderId` (a note).',
          )
        }
        const zone = await userTimeZone(userId)
        if (occurrenceId) {
          const access = await requireFiringAccess(principal, occurrenceId)
          const { occurrence } = await checkOccurrenceItem(
            userId,
            occurrenceId,
            {
              itemId,
              checked,
            },
          )
          return { firing: presentOccurrence(occurrence, access, zone) }
        }
        const access = await requireReminderAccess(principal, reminderId!)
        const { reminder } = await checkNoteItem(userId, reminderId!, {
          itemId,
          checked,
        })
        return {
          note: presentReminderSummary(reminder, access, zone),
          checkedItemIds: reminder.checkedItemIds,
        }
      }),
  )
}
