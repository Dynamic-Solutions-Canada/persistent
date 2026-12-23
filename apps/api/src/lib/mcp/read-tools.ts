/**
 * Read-only MCP tools: list, inspect and search the user's reminders and
 * firings. They see everything the user sees, including reminders shared with
 * or assigned to them, and say per item whether the assistant may change it.
 */
import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import {
  reminderMatchesSearch,
  reminderTypeSchema,
  searchTerms,
  type Reminder,
} from '@persistent/shared'
import { notFound } from '../http-error.js'
import { listOwnedReminders } from '../reminder-operations/reminder-writes.js'
import {
  findReadableReminder,
  listRemindersSharedWithUser,
  reminderFirings,
} from '../reminder-operations/reminder-reads.js'
import {
  listOccurrences,
  searchHistory,
} from '../reminder-operations/occurrence-feeds.js'
import { agentAccessFor, requireReminderAccess } from './access.js'
import {
  presentOccurrence,
  presentReminderDetail,
  presentReminderSummary,
} from './present.js'
import { presentTime, userTimeZone } from './time.js'
import { runTool, type ToolContext } from './tool-kit.js'

const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const

/** Access levels for a set of firings, keyed by reminder id. */
async function accessForOccurrences(
  userId: string,
  occurrences: ReadonlyArray<{ reminderId: string }>,
) {
  return agentAccessFor(userId, [
    ...new Set(occurrences.map((occurrence) => occurrence.reminderId)),
  ])
}

/** Register the read tools on a server for one caller. */
export function registerReadTools(
  server: McpServer,
  context: ToolContext,
): void {
  const { userId } = context.principal

  server.registerTool(
    'list_reminders',
    {
      title: 'List reminders',
      description:
        "List the user's reminders, newest first: their own and those shared with or assigned to them. Each says who else it involves (`access`). Optionally filter by search text or type. Use get_reminder for checklists, medications and upcoming times.",
      inputSchema: {
        query: z
          .string()
          .optional()
          .describe(
            'Words that must all appear in the title, details, checklist or medications.',
          ),
        type: reminderTypeSchema
          .optional()
          .describe('Only reminders of this type.'),
        include: z
          .enum(['all', 'own', 'shared'])
          .default('all')
          .describe(
            'own: only reminders the user owns. shared: only ones shared with them.',
          ),
        limit: z.number().int().min(1).max(100).default(25),
        offset: z.number().int().min(0).default(0),
      },
      annotations: { title: 'List reminders', ...readOnly },
    },
    async (input) =>
      runTool(context, 'list_reminders', 'read', async () => {
        const zone = await userTimeZone(userId)
        const own =
          input.include === 'shared'
            ? []
            : (await listOwnedReminders(userId)).reminders
        const shared =
          input.include === 'own'
            ? []
            : await listRemindersSharedWithUser(userId)
        const terms = input.query ? searchTerms(input.query) : []
        const matches = [...own, ...shared].filter(
          (reminder: Reminder) =>
            (!input.type || reminder.type === input.type) &&
            (terms.length === 0 || reminderMatchesSearch(reminder, terms)),
        )
        const page = matches.slice(input.offset, input.offset + input.limit)
        const access = await agentAccessFor(
          userId,
          page.map((reminder) => reminder.id),
        )
        return {
          timeZone: zone,
          total: matches.length,
          nextOffset:
            input.offset + page.length < matches.length
              ? input.offset + page.length
              : null,
          reminders: page.flatMap((reminder) => {
            // Absent only when access was removed while this list was being read.
            const reminderAccess = access.get(reminder.id)
            return reminderAccess
              ? [presentReminderSummary(reminder, reminderAccess, zone)]
              : []
          }),
        }
      }),
  )

  server.registerTool(
    'get_reminder',
    {
      title: 'Get a reminder',
      description:
        'One reminder in full: schedule, details, checklist items with ids, medications, its next few firings and any nagging now, and `version`, which update_reminder needs.',
      inputSchema: { reminderId: z.string().describe('The reminder id.') },
      annotations: { title: 'Get a reminder', ...readOnly },
    },
    async ({ reminderId }) =>
      runTool(context, 'get_reminder', 'read', async () => {
        const reminder = await findReadableReminder(userId, reminderId)
        if (!reminder) throw notFound('Reminder not found.')
        const zone = await userTimeZone(userId)
        const access = await requireReminderAccess(userId, reminderId)
        const firings = await reminderFirings(userId, reminderId)
        return {
          timeZone: zone,
          reminder: presentReminderDetail(reminder, access, zone, firings),
        }
      }),
  )

  server.registerTool(
    'list_upcoming',
    {
      title: 'List upcoming firings',
      description:
        'Firings that are scheduled but not yet due, soonest first, within the next `days` days.',
      inputSchema: {
        days: z.number().int().min(1).max(60).default(7),
        limit: z.number().int().min(1).max(100).default(25),
      },
      annotations: { title: 'List upcoming firings', ...readOnly },
    },
    async ({ days, limit }) =>
      runTool(context, 'list_upcoming', 'read', async () => {
        const zone = await userTimeZone(userId)
        const until = Date.now() + days * 24 * 60 * 60 * 1000
        const { occurrences } = await listOccurrences(userId, 'upcoming')
        const within = occurrences
          .filter((occurrence) => Date.parse(occurrence.scheduledFor) <= until)
          .slice(0, limit)
        const access = await accessForOccurrences(userId, within)
        return {
          timeZone: zone,
          now: presentTime(new Date(), zone),
          firings: within.map((occurrence) =>
            presentOccurrence(
              occurrence,
              access.get(occurrence.reminderId),
              zone,
            ),
          ),
        }
      }),
  )

  server.registerTool(
    'list_needs_attention',
    {
      title: 'List reminders needing attention',
      description:
        'Firings that are nagging the user now (fired and not done), including snoozed ones, newest first. Use their occurrenceId with complete_occurrence, snooze_occurrence or check_item.',
      inputSchema: {},
      annotations: { title: 'List reminders needing attention', ...readOnly },
    },
    async () =>
      runTool(context, 'list_needs_attention', 'read', async () => {
        const zone = await userTimeZone(userId)
        const { occurrences } = await listOccurrences(userId, 'active')
        const access = await accessForOccurrences(userId, occurrences)
        return {
          timeZone: zone,
          now: presentTime(new Date(), zone),
          firings: occurrences.map((occurrence) =>
            presentOccurrence(
              occurrence,
              access.get(occurrence.reminderId),
              zone,
            ),
          ),
        }
      }),
  )

  server.registerTool(
    'search_history',
    {
      title: 'Search history',
      description:
        'Past firings (done or missed), newest first, 50 per page. With `query`, only reminders matching every word. Pass `cursor` from the previous page to continue.',
      inputSchema: {
        query: z.string().optional(),
        cursor: z.string().optional(),
      },
      annotations: { title: 'Search history', ...readOnly },
    },
    async ({ query, cursor }) =>
      runTool(context, 'search_history', 'read', async () => {
        const zone = await userTimeZone(userId)
        const page = query
          ? await searchHistory(userId, query, cursor)
          : await listOccurrences(userId, 'history', cursor)
        const access = await accessForOccurrences(userId, page.occurrences)
        return {
          timeZone: zone,
          nextCursor: page.nextCursor,
          firings: page.occurrences.map((occurrence) =>
            presentOccurrence(
              occurrence,
              access.get(occurrence.reminderId),
              zone,
            ),
          ),
        }
      }),
  )
}
