/**
 * Saving the account's own preferences (`PATCH /api/auth/preferences`): email
 * language, the new-reminder Done default and the time zone.
 *
 * These live on the account profile rather than in a query of their own, so a
 * save reloads the profile (`refreshSession`) and every screen reading `useAuth`
 * picks the new value up. The account's other devices hear of it over the
 * WebSocket (`account.changed`). A save needs the server: it is not queued
 * offline, because a time zone change moves pending alarms and has to happen
 * when the person chooses it, not whenever the device next reconnects.
 */
import { useState } from 'react'
import type { AccountPreferencesInput } from '@persistent/shared'
import { useAuth } from '../auth/useAuth.js'
import { apiFetch } from '../lib/apiClient.js'
import { notify } from '../lib/toast.js'
import { extractErrorMessage } from '../localization/errorMessage.js'

export interface AccountPreferencesSaver {
  /** True while a save is in flight; controls disable themselves meanwhile. */
  busy: boolean
  /**
   * Save `changes` and reload the profile. On failure shows the server's
   * message, or `failureText` when it has none, and resolves false.
   */
  save: (
    changes: AccountPreferencesInput,
    failureText: string,
  ) => Promise<boolean>
}

/** Save account preferences from a settings control or prompt. */
export function useSaveAccountPreferences(): AccountPreferencesSaver {
  const { refreshSession } = useAuth()
  const [busy, setBusy] = useState(false)

  async function save(
    changes: AccountPreferencesInput,
    failureText: string,
  ): Promise<boolean> {
    setBusy(true)
    try {
      await apiFetch('/api/auth/preferences', {
        method: 'PATCH',
        body: JSON.stringify(changes),
      })
      await refreshSession()
      return true
    } catch (error) {
      notify(extractErrorMessage(error, failureText), 'danger')
      return false
    } finally {
      setBusy(false)
    }
  }

  return { busy, save }
}
