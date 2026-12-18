/**
 * Writes whose failure an open form shows itself.
 *
 * The mutation cache raises a toast for every failed write (lib/queryClient.ts). When a form is
 * waiting for that write it already shows the error, and the toast only repeated it on top of
 * the form's buttons.
 */
const shownByForm = new Set<unknown>()

/**
 * Wait for a write on behalf of a form that will show its failure, without the toast.
 *
 * The claim ends with the wait, so a write that is queued and fails later still raises the
 * toast. The caller must report a rejection itself, including when its form has since closed.
 *
 * @param variables The exact value passed to the mutation, which identifies the write.
 * @param wait Starts the write and resolves when the form no longer needs to wait.
 */
export async function withFormErrors<T>(
  variables: unknown,
  wait: () => Promise<T>,
): Promise<T> {
  shownByForm.add(variables)
  try {
    return await wait()
  } finally {
    shownByForm.delete(variables)
  }
}

/** Whether a form is waiting for this write and will show its failure. */
export function isShownByForm(variables: unknown): boolean {
  return shownByForm.has(variables)
}
