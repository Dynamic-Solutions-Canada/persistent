/**
 * Share and assignment requests addressed to this account (#35). They are online
 * only: answering needs the server, and a `request.changed` WebSocket event
 * refreshes the list when a request arrives, is withdrawn, or is answered on
 * another device.
 */
import { useMutation, useQuery } from '@tanstack/react-query'
import type {
  IncomingRequest,
  IncomingRequestList,
  RequestResponse,
} from '@persistent/shared'
import { apiFetch } from '../lib/apiClient.js'
import { queryClient, queryKeys } from '../lib/queryClient.js'

/** Requests waiting for this account's answer, newest first. */
export function useIncomingRequests() {
  return useQuery({
    queryKey: queryKeys.requests,
    queryFn: async () =>
      (await apiFetch<IncomingRequestList>('/api/requests')).requests,
  })
}

/**
 * Accept or decline one request. Accepting adds the reminder to this account's
 * lists, so those refresh too; the server's events cover other devices.
 */
export function useAnswerRequest() {
  return useMutation({
    mutationFn: ({
      request,
      answer,
    }: {
      request: Pick<IncomingRequest, 'kind' | 'id'>
      answer: RequestResponse
    }) =>
      apiFetch<{ ok: true }>(
        `/api/requests/${request.kind}/${encodeURIComponent(request.id)}/${answer}`,
        { method: 'POST' },
      ),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.requests })
      void queryClient.invalidateQueries({ queryKey: queryKeys.receivedShares })
      void queryClient.invalidateQueries({ queryKey: queryKeys.reminders })
      void queryClient.invalidateQueries({ queryKey: ['occurrences'] })
    },
  })
}
