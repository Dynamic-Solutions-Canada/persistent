/** Reminder sharing queries and online mutations. Access changes require a server response. */
import { useMutation, useQuery } from '@tanstack/react-query'
import type {
  ReminderShare,
  ReminderSharingAccess,
  SharedReminder,
  ShareInput,
} from '@persistent/shared'
import { apiFetch } from '../lib/apiClient.js'
import { queryClient, queryKeys } from '../lib/queryClient.js'

export function useReceivedShares() {
  return useQuery({
    queryKey: queryKeys.receivedShares,
    queryFn: async () =>
      (await apiFetch<{ reminders: SharedReminder[] }>('/api/shares/received'))
        .reminders,
  })
}

export function useShareRecipients() {
  return useQuery({
    queryKey: ['shares', 'recipients'],
    queryFn: async () =>
      (await apiFetch<{ recipients: string[] }>('/api/shares/recipients'))
        .recipients,
  })
}

export function useReminderShares(reminderId: string) {
  return useQuery({
    queryKey: ['shares', reminderId],
    queryFn: () => apiFetch<ReminderSharingAccess>(`/api/shares/${reminderId}`),
    enabled: Boolean(reminderId),
  })
}

export function useSaveReminderShare(reminderId: string) {
  return useMutation({
    mutationFn: (input: ShareInput) =>
      apiFetch<{ share: ReminderShare }>(`/api/shares/${reminderId}`, {
        method: 'PUT',
        body: JSON.stringify(input),
      }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['shares'] })
      void queryClient.invalidateQueries({ queryKey: ['shares', 'recipients'] })
      void queryClient.invalidateQueries({ queryKey: queryKeys.reminders })
    },
  })
}

export function useRemoveReminderShare(reminderId: string) {
  return useMutation({
    mutationFn: (share: ReminderShare) =>
      apiFetch<{ ok: true }>(
        // An email invitation is keyed by address; a member or a request awaiting
        // an answer by account, and removing the request withdraws it.
        share.pending && !share.awaitingResponse
          ? `/api/shares/${reminderId}/invitations/${encodeURIComponent(share.email)}`
          : `/api/shares/${reminderId}/${share.recipientId}`,
        { method: 'DELETE' },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['shares'] })
      void queryClient.invalidateQueries({ queryKey: queryKeys.reminders })
    },
  })
}

export function useLeaveSharedReminder() {
  return useMutation({
    mutationFn: (reminderId: string) =>
      apiFetch<{ ok: true }>(`/api/shares/received/${reminderId}`, {
        method: 'DELETE',
      }),
    onSuccess: () =>
      void queryClient.invalidateQueries({
        queryKey: queryKeys.receivedShares,
      }),
  })
}

export function useResendShareInvitation(reminderId: string) {
  return useMutation({
    mutationFn: (email: string) =>
      apiFetch<{ ok: true }>(
        `/api/shares/${reminderId}/invitations/${encodeURIComponent(email)}/resend`,
        { method: 'POST' },
      ),
  })
}
