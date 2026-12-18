/**
 * Tell a write the server answered from one that is waiting in the offline queue.
 *
 * `navigator.onLine` cannot answer that: it stays true while the network is up and our server
 * is not. TanStack Query then holds the write until the session is confirmed
 * (auth/sessionNetwork.ts), so a form awaiting it would spin until the server came back.
 */
import type { QueryClient } from '@tanstack/react-query'
import type { LocalSession } from '../auth/loadSession.js'
import { withFormErrors } from './formErrors.js'
import { queryKeys } from './queryClient.js'

export type SendOutcome<T> = { queued: false; result: T } | { queued: true }

/**
 * Start a write and wait until the server answers it or it is known to be queued.
 *
 * A write that is only held back by a session check still in progress keeps waiting: it counts
 * as queued once that check ends offline. A request already sent never does, because its
 * failure still has to reach the form.
 *
 * @param queryClient The client that owns the write and the session query.
 * @param variables The exact object passed to the mutation, which identifies this write.
 * @param send Starts the mutation, normally its `mutateAsync`.
 * @returns the server's result, or `queued: true` when the write will replay after reconnecting.
 *   A queued write that fails later is reported by the mutation cache's toast.
 * @throws whatever the write throws while the form is still waiting for it. No toast is raised
 *   for that failure, so the caller must show it (lib/formErrors.ts).
 */
export async function sendOrQueue<V, T>(
  queryClient: QueryClient,
  variables: V,
  send: (variables: V) => Promise<T>,
): Promise<SendOutcome<T>> {
  const mutations = queryClient.getMutationCache()
  const queries = queryClient.getQueryCache()

  const isQueued = () => {
    const session = queryClient.getQueryData<LocalSession>(queryKeys.auth)
    if (navigator.onLine && !session?.offline) return false
    return mutations
      .getAll()
      .some(
        ({ state }) =>
          state.status === 'pending' &&
          state.isPaused &&
          state.variables === variables,
      )
  }

  let stopWatching = () => {}
  const queued = new Promise<SendOutcome<T>>((resolve) => {
    const check = () => {
      if (isQueued()) resolve({ queued: true })
    }
    const unsubscribes = [mutations.subscribe(check), queries.subscribe(check)]
    stopWatching = () => unsubscribes.forEach((unsubscribe) => unsubscribe())
  })

  try {
    return await withFormErrors(variables, () =>
      Promise.race([
        send(variables).then((result) => ({ queued: false as const, result })),
        queued,
      ]),
    )
  } finally {
    stopWatching()
  }
}
