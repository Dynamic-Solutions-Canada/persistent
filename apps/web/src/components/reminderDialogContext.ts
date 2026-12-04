import type { Occurrence } from '@persistent/shared'
import { createContext, useContext } from 'react'

export interface ReminderDialogActions {
  view: (id: string, occurrence?: Occurrence) => void
  edit: (id: string) => void
  /** Open the editor for a new reminder. */
  create: () => void
  /** Open the editor for a new note: no schedule, never notifies. */
  createNote: () => void
}

export const ReminderDialogContext =
  createContext<ReminderDialogActions | null>(null)

/** Open a reminder over the current screen without changing its route. */
export function useReminderDialogs(): ReminderDialogActions {
  const actions = useContext(ReminderDialogContext)
  if (!actions)
    throw new Error('Reminder dialogs are unavailable outside the app shell')
  return actions
}
