/**
 * Apply a list view (`lib/listView.ts`) to a list's items: filter, then sort,
 * then split into groups. Pure, so the screens and the tests share one answer.
 *
 * Items arrive in each list's default order (`data/lists.ts`); the "default"
 * sort keeps that order, so a list nobody has customised looks exactly as before.
 */
import type { Occurrence, Reminder, ReminderType } from '@persistent/shared'
import { tr } from '../localization/i18n.js'
import { noteTypeLabel, reminderTypeLabel } from './format.js'
import { isUnscheduledFiring } from './occurrenceSchedule.js'
import type { GroupKey, ListName, ListView } from './listView.js'
import {
  DATE_GROUP_ORDER,
  dateGroupOf,
  type DateGroupKey,
} from './dateGroups.js'

/** What arranging reads from an item; every list's items have these. */
export interface ArrangeableItem {
  reminder: Reminder
  received: boolean
  /** Current only: the firing this item is. */
  occurrence?: Occurrence
  /** Upcoming only: the next firing, or null when there is none. */
  next?: Date | null
}

export interface ItemGroup<T> {
  /** Stable key for React; also the group's identity. */
  key: string
  /** Heading shown above the group, or null for the single ungrouped list. */
  label: string | null
  items: T[]
}

export interface ArrangedList<T> {
  groups: ItemGroup<T>[]
  /** How many items the filters left out. */
  hidden: number
}

const TYPE_ORDER: readonly ReminderType[] = ['NONE', 'TODO', 'MEDICATION']

/** Filter, sort and group `items` for `list` as `view` asks. */
export function arrangeList<T extends ArrangeableItem>(
  list: ListName,
  items: readonly T[],
  view: ListView,
  now: Date = new Date(),
  /** The viewer's account zone, which shared reminders' cards show times in. */
  accountTimeZone?: string,
): ArrangedList<T> {
  const shown = items.filter((item) => passesFilters(item, view))
  const sorted = sortItems(shown, view)
  return {
    groups: groupItems(list, sorted, view.group, now, accountTimeZone),
    hidden: items.length - shown.length,
  }
}

/** Whether an item survives the view's filters. */
function passesFilters(item: ArrangeableItem, view: ListView): boolean {
  if (view.types.length > 0 && !view.types.includes(item.reminder.type)) {
    return false
  }
  if (view.owner === 'mine' && item.received) return false
  if (view.owner === 'shared' && !item.received) return false
  if (!view.showPaused && !item.reminder.active) return false
  return true
}

/** A firing's due time, which "Oldest first" orders by (stable across re-nags). */
function dueTime(occurrence: Occurrence | undefined): number {
  return occurrence ? Date.parse(occurrence.scheduledFor) : 0
}

/** Sort a copy of `items`; "default" keeps the list's own order. */
function sortItems<T extends ArrangeableItem>(
  items: readonly T[],
  view: ListView,
): T[] {
  const copy = [...items]
  switch (view.sort) {
    case 'oldest':
      return copy.sort((a, b) => dueTime(a.occurrence) - dueTime(b.occurrence))
    case 'title':
      return copy.sort((a, b) =>
        a.reminder.title.localeCompare(b.reminder.title, undefined, {
          sensitivity: 'base',
          numeric: true,
        }),
      )
    case 'newest':
      return copy.sort(
        (a, b) =>
          Date.parse(b.reminder.createdAt) - Date.parse(a.reminder.createdAt),
      )
    default:
      return copy
  }
}

/** Split sorted items into labelled groups, keeping their order inside each. */
function groupItems<T extends ArrangeableItem>(
  list: ListName,
  items: readonly T[],
  group: GroupKey,
  now: Date,
  accountTimeZone?: string,
): ItemGroup<T>[] {
  if (group === 'none') return [{ key: 'all', label: null, items: [...items] }]

  const buckets = new Map<string, ItemGroup<T>>()
  for (const item of items) {
    const { key, label } = groupOf(list, item, group, now, accountTimeZone)
    const bucket = buckets.get(key) ?? { key, label, items: [] }
    bucket.items.push(item)
    buckets.set(key, bucket)
  }
  return [...buckets.values()].sort(
    (a, b) => groupRank(list, group, a.key) - groupRank(list, group, b.key),
  )
}

/** The group an item falls in, with its heading. */
function groupOf(
  list: ListName,
  item: ArrangeableItem,
  group: GroupKey,
  now: Date,
  accountTimeZone?: string,
): { key: string; label: string } {
  switch (group) {
    case 'type':
      return {
        key: item.reminder.type,
        label:
          list === 'notes'
            ? noteTypeLabel(item.reminder.type)
            : reminderTypeLabel(item.reminder.type),
      }
    case 'shared':
      return item.received
        ? { key: 'shared', label: tr('Shared with me') }
        : { key: 'mine', label: tr('Mine') }
    default:
      // Shared reminders' cards show times in the account's zone, so their
      // date groups use it too; owned ones use this device's, like their cards.
      return dateGroup(
        list,
        groupDate(list, item),
        now,
        item.received ? accountTimeZone : undefined,
      )
  }
}

/**
 * The date each list groups by, as Windows Explorer groups files by date: the due
 * time a firing's card shows (Current), the next firing (Upcoming), or when a
 * note was last edited (Notes, like Explorer's "Date modified").
 */
function groupDate(list: ListName, item: ArrangeableItem): Date | null {
  // Current groups by the due time its card shows, and a reminder with no due
  // date by that rather than by the moment it was created.
  if (list === 'current') {
    if (!item.occurrence || isUnscheduledFiring(item.reminder)) return null
    return new Date(item.occurrence.scheduledFor)
  }
  if (list === 'upcoming') return item.next ?? null
  return new Date(item.reminder.updatedAt)
}

/** An Explorer-style date group, or "no date" for an item without one. */
function dateGroup(
  list: ListName,
  date: Date | null,
  now: Date,
  timeZone?: string,
): { key: string; label: string } {
  if (!date) {
    return {
      key: 'none',
      label:
        list === 'current' ? tr('No due date') : tr('No upcoming notification'),
    }
  }
  const key = dateGroupOf(date, now, undefined, timeZone)
  return { key, label: dateGroupLabel(key) }
}

/** The heading of each date group. */
function dateGroupLabel(key: DateGroupKey): string {
  switch (key) {
    case 'longAgo':
      return tr('A long time ago')
    case 'earlierThisYear':
      return tr('Earlier this year')
    case 'lastMonth':
      return tr('Last month')
    case 'earlierThisMonth':
      return tr('Earlier this month')
    case 'lastWeek':
      return tr('Last week')
    case 'earlierThisWeek':
      return tr('Earlier this week')
    case 'yesterday':
      return tr('Yesterday')
    case 'today':
      return tr('Today')
    case 'tomorrow':
      return tr('Tomorrow')
    case 'laterThisWeek':
      return tr('Later this week')
    case 'nextWeek':
      return tr('Next week')
    case 'laterThisMonth':
      return tr('Later this month')
    case 'nextMonth':
      return tr('Next month')
    case 'laterThisYear':
      return tr('Later this year')
    default:
      return tr('Next year or later')
  }
}

/**
 * Fixed order of groups. Dates run soonest first on Upcoming and most recent
 * first on Current and Notes, with undated items last; other groupings have a
 * set order.
 */
function groupRank(list: ListName, group: GroupKey, key: string): number {
  if (group === 'date') {
    if (key === 'none') return DATE_GROUP_ORDER.length
    const index = DATE_GROUP_ORDER.indexOf(key as DateGroupKey)
    return list === 'upcoming' ? index : DATE_GROUP_ORDER.length - 1 - index
  }
  const order: Record<Exclude<GroupKey, 'date'>, readonly string[]> = {
    none: [],
    type: TYPE_ORDER,
    shared: ['mine', 'shared'],
  }
  const rank = order[group].indexOf(key)
  return rank < 0 ? order[group].length : rank
}
