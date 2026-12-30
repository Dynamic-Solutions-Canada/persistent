/**
 * Which connected assistants may handle medication reminders.
 *
 * OpenAI does not accept plugins that take part in a medical workflow, and
 * rejected ours for collecting medicine names and quantities (December 2026). So
 * a connection from ChatGPT is never offered the medication fields and never
 * sees a medication reminder, not even its title. Every other assistant is
 * unaffected. Privacy, Help and docs/agent-access-architecture.md say so openly.
 *
 * Hiding one silently would let ChatGPT say that nothing is due while a
 * medication reminder nags, so results carry a `notice` when something was held
 * back. The notice never names the kind of reminder.
 */
import type { ReminderType } from '@persistent/shared'
import { HttpError } from '../http-error.js'

/** Domains OpenAI signs users in from; their subdomains count too. */
const OPENAI_DOMAINS = ['chatgpt.com', 'openai.com'] as const

/** The part of a connection this policy reads. */
export interface MedicationAccess {
  /** Whether this assistant may see and set medication reminders. */
  medicationReminders: boolean
}

/** Whether a URL is on one of OpenAI's domains; anything unparsable is not. */
function isOpenAiUrl(value: string): boolean {
  if (!URL.canParse(value)) return false
  const { hostname } = new URL(value)
  return OPENAI_DOMAINS.some(
    (domain) => hostname === domain || hostname.endsWith(`.${domain}`),
  )
}

/**
 * Whether a client may handle medication reminders.
 *
 * The addresses decide, not the client's name: a name is free text, while
 * sign-in only ever returns to a listed redirect address. The id is checked too,
 * because ChatGPT identifies itself by the URL of its metadata document.
 */
export function allowsMedicationReminders(client: {
  id: string
  redirectUris: readonly string[]
}): boolean {
  return ![client.id, ...client.redirectUris].some(isOpenAiUrl)
}

/** The reminder types kept from this assistant, for a feed query to leave out. */
export function hiddenTypesFor(
  access: MedicationAccess,
): readonly ReminderType[] {
  return access.medicationReminders ? [] : ['MEDICATION']
}

/** Whether a reminder of this type must be kept from this assistant. */
export function isHiddenFrom(
  access: MedicationAccess,
  type: ReminderType,
): boolean {
  return hiddenTypesFor(access).includes(type)
}

/**
 * Refuse to act on a reminder this assistant may not see.
 *
 * @throws 403 telling the assistant where the user can find it.
 */
export function assertVisibleTo(
  access: MedicationAccess,
  type: ReminderType,
): void {
  if (isHiddenFrom(access, type)) {
    throw new HttpError(
      403,
      'This reminder is not available to this assistant. The user can open Persistent to see or change it.',
    )
  }
}

/**
 * The field to spread into a list result when something was held back, so the
 * assistant does not present a partial list as complete. Empty otherwise.
 */
export function hiddenNotice(anyHidden: boolean): { notice?: string } {
  if (!anyHidden) return {}
  return {
    notice:
      'This list is incomplete: some reminders are not available to this assistant. Tell the user to open Persistent to see them.',
  }
}
