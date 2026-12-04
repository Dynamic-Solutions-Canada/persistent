/**
 * How the person has chosen to view each list: its sort, its grouping and, where
 * allowed, its filters (GitHub issues #30–#32). A device preference, kept per
 * list in localStorage (`LIST_VIEW_KEY`), because it describes how this screen is
 * read here rather than anything about the reminders themselves.
 *
 * Current offers sort and group only. Its whole point is what is still nagging,
 * so nothing there can be filtered out of sight.
 *
 * The arranging itself (sorting, grouping, filtering items) is in
 * `lib/listArrange.ts`; the shared list hooks in `data/lists.ts` stay in their
 * default order so Search is unaffected. The Windows widget builds its own list
 * and never follows these choices.
 */
import { useState } from 'react'
import type { ReminderType } from '@persistent/shared'
import { LIST_VIEW_KEY } from './deviceStorage.js'

export type ListName = 'current' | 'upcoming' | 'notes'

export type SortKey = 'default' | 'oldest' | 'title' | 'newest'
export type GroupKey = 'none' | 'date' | 'type' | 'shared'
/** Whose reminders to show: everyone's, only mine, or only ones shared with me. */
export type OwnerFilter = 'all' | 'mine' | 'shared'

export interface ListView {
  sort: SortKey
  group: GroupKey
  /** Types to show; empty means every type. */
  types: ReminderType[]
  owner: OwnerFilter
  /** Upcoming only: include paused reminders. */
  showPaused: boolean
}

export const DEFAULT_LIST_VIEW: ListView = {
  sort: 'default',
  group: 'none',
  types: [],
  owner: 'all',
  showPaused: true,
}

/** The choices each list offers, in the order the panel shows them. */
export const LIST_VIEW_OPTIONS: Record<
  ListName,
  {
    sorts: readonly SortKey[]
    groups: readonly GroupKey[]
    /** Whether this list may be filtered at all. */
    filters: boolean
    types: readonly ReminderType[]
  }
> = {
  current: {
    sorts: ['default', 'oldest', 'title'],
    groups: ['none', 'date', 'type', 'shared'],
    filters: false,
    types: [],
  },
  upcoming: {
    sorts: ['default', 'title', 'newest'],
    groups: ['none', 'date', 'type', 'shared'],
    filters: true,
    types: ['NONE', 'TODO', 'MEDICATION'],
  },
  notes: {
    sorts: ['default', 'title'],
    groups: ['none', 'date', 'type', 'shared'],
    filters: true,
    types: ['NONE', 'TODO'],
  },
}

/** How many filters narrow the list, for the "N hidden" line and the badge. */
export function activeFilterCount(view: ListView): number {
  return (
    (view.types.length > 0 ? 1 : 0) +
    (view.owner !== 'all' ? 1 : 0) +
    (view.showPaused ? 0 : 1)
  )
}

/** The same view with every filter cleared, keeping its sort and grouping. */
export function withoutFilters(view: ListView): ListView {
  return {
    ...view,
    types: [],
    owner: 'all',
    showPaused: DEFAULT_LIST_VIEW.showPaused,
  }
}

/** Whether the view differs from the list's default order in any way. */
export function isCustomView(view: ListView): boolean {
  return (
    view.sort !== 'default' ||
    view.group !== 'none' ||
    activeFilterCount(view) > 0
  )
}

type StoredViews = Partial<Record<ListName, Partial<ListView>>>

/** Read every list's stored view, tolerating a missing or corrupt entry. */
function readViews(): StoredViews {
  try {
    const raw = window.localStorage.getItem(LIST_VIEW_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' ? (parsed as StoredViews) : {}
  } catch {
    return {}
  }
}

/**
 * Keep only choices this list still offers, so a value stored by another build
 * (or another list's option) cannot leave the screen in a state it cannot show.
 */
export function sanitizeView(
  list: ListName,
  stored: Partial<ListView> | undefined,
): ListView {
  const options = LIST_VIEW_OPTIONS[list]
  const view = { ...DEFAULT_LIST_VIEW, ...stored }
  return {
    sort: options.sorts.includes(view.sort) ? view.sort : 'default',
    group: options.groups.includes(view.group) ? view.group : 'none',
    types: options.filters
      ? (Array.isArray(view.types) ? view.types : []).filter((type) =>
          options.types.includes(type),
        )
      : [],
    owner:
      options.filters && ['all', 'mine', 'shared'].includes(view.owner)
        ? view.owner
        : 'all',
    showPaused: list === 'upcoming' ? view.showPaused !== false : true,
  }
}

/** One list's view and a setter that also saves it on this device. */
export function useListView(
  list: ListName,
): [ListView, (next: ListView) => void] {
  const [view, setView] = useState(() => sanitizeView(list, readViews()[list]))
  const update = (next: ListView) => {
    setView(next)
    try {
      window.localStorage.setItem(
        LIST_VIEW_KEY,
        JSON.stringify({ ...readViews(), [list]: next }),
      )
    } catch {
      // Storage full or blocked: the choice still applies until the app closes.
    }
  }
  return [view, update]
}
