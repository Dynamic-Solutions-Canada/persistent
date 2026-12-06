/**
 * Prisma rows to the integration API v1 shapes (`packages/shared/src/integration.ts`).
 * Kept apart from serializers.ts because this contract is versioned for external
 * clients and must not change shape when the web app's DTOs do.
 */
import type {
  Reminder as ReminderRow,
  ReminderOccurrence,
} from '../generated/prisma/client.js'
import {
  formatMedication,
  medicationList,
  todoItems,
  type IntegrationFiring,
  type IntegrationReminder,
  type Occurrence,
  type TypeData,
} from '@persistent/shared'
import { toCheckedItemIds } from './serializers.js'

/**
 * A reminder as `viewerId` sees it.
 *
 * @param checkedItemIds The firing's ticks. Omitted for a definition, which then
 *   shows a note's own ticks (only a note keeps ticks on the reminder itself).
 */
export function toIntegrationReminder(
  row: ReminderRow,
  viewerId: string,
  checkedItemIds: readonly string[] = toCheckedItemIds(row.checkedItems),
): IntegrationReminder {
  const typeData = (row.typeData ?? {}) as TypeData
  const checked = new Set(checkedItemIds)
  return {
    id: row.id,
    title: row.title,
    notes: row.details,
    type: row.type,
    checklist: todoItems(typeData).map((item) => ({
      id: item.id,
      text: item.text,
      checked: checked.has(item.id),
    })),
    medications: medicationList(typeData).map(formatMedication),
    shared: row.userId !== viewerId,
    active: row.active,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/**
 * A firing as `viewerId` sees it. Pass the occurrence already projected for the
 * viewer (`occurrenceForActor`), or the shared `Occurrence` DTO a broadcast carried.
 */
export function toIntegrationFiring(
  occurrence: ReminderOccurrence | Occurrence,
  reminder: ReminderRow,
  viewerId: string,
): IntegrationFiring {
  const iso = (value: Date | string | null): string | null =>
    value === null ? null : new Date(value).toISOString()
  const checkedItemIds =
    'checkedItems' in occurrence
      ? toCheckedItemIds(occurrence.checkedItems)
      : occurrence.checkedItemIds
  return {
    id: occurrence.id,
    reminderId: occurrence.reminderId,
    status: occurrence.status,
    scheduledFor: new Date(occurrence.scheduledFor).toISOString(),
    firedAt: iso(occurrence.firedAt),
    snoozedUntil: iso(occurrence.snoozedUntil),
    escalatedAt: iso(occurrence.escalatedAt),
    acknowledgedAt: iso(occurrence.acknowledgedAt),
    reminder: toIntegrationReminder(reminder, viewerId, checkedItemIds),
  }
}
