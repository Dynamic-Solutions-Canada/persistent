/** Stable identifiers for application-owned errors. External/provider strings never become catalog keys. */
export const applicationErrorCodes: Readonly<Record<string, string>> = {
  'Not found.': 'error.not-found',
  'Internal server error.': 'error.internal-server-error',
  'Request failed.': 'error.request-failed',
  'Something went wrong.': 'error.something-went-wrong',
  'Administrator access required.': 'error.administrator-access-required',
  'Sign in to continue.': 'error.sign-in-to-continue',
  'Email delivery is not configured.': 'error.email-delivery-is-not-configured',
  'Email delivery failed.': 'error.email-delivery-failed',
  'Email delivery is misconfigured.': 'error.email-delivery-is-misconfigured',
  'Too many sign-in codes requested. Try again in a few minutes.':
    'error.too-many-signin-codes-requested-try-again-in-a-few-minutes',
  'Email invitations are unavailable right now.':
    'error.email-invitations-are-unavailable-right-now',
  'Too many invitations sent. Try again later.':
    'error.too-many-invitations-sent-try-again-later',
  'Reminder not found.': 'error.reminder-not-found',
  'Passkey challenge expired. Please try again.':
    'error.passkey-challenge-expired-please-try-again',
  'Passkey challenge mismatch. Please try again.':
    'error.passkey-challenge-mismatch-please-try-again',
  'Choose a 7-day or 30-day activity window.':
    'error.choose-a-7day-or-30day-activity-window',
  'Choose a 30-day, 90-day or 365-day growth window.':
    'error.choose-a-30day-90day-or-365day-growth-window',
  'Announcement not found.': 'error.announcement-not-found',
  'Too many assignments created. Try again later.':
    'error.too-many-assignments-created-try-again-later',
  'Choose someone other than yourself.':
    'error.choose-someone-other-than-yourself',
  'Pending assignment not found.': 'error.pending-assignment-not-found',
  'Too many requests. Try again later.':
    'error.too-many-requests-try-again-later',
  'Enter a valid email address.': 'error.enter-a-valid-email-address',
  'Too many attempts. Try again later.':
    'error.too-many-attempts-try-again-later',
  'Enter the code from your email.': 'error.enter-the-code-from-your-email',
  'That code is invalid or expired.': 'error.that-code-is-invalid-or-expired',
  'This sign-in request is not valid.':
    'error.this-signin-request-is-not-valid',
  'Google sign-in is not configured.': 'error.google-signin-is-not-configured',
  'Invalid Google credential.': 'error.invalid-google-credential',
  'Could not verify the Google sign-in.':
    'error.could-not-verify-the-google-signin',
  'Google account email is not verified.':
    'error.google-account-email-is-not-verified',
  'Apple sign-in is not configured.': 'error.apple-signin-is-not-configured',
  'Invalid Apple credential.': 'error.invalid-apple-credential',
  'Could not verify the Apple sign-in.':
    'error.could-not-verify-the-apple-signin',
  'Apple account email is not verified.':
    'error.apple-account-email-is-not-verified',
  'Choose a supported email language.':
    'error.choose-a-supported-email-language',
  'Choose a valid time zone.': 'error.choose-a-valid-time-zone',
  'Confirm your email address to delete your account.':
    'error.confirm-your-email-address-to-delete-your-account',
  'Account not found.': 'error.account-not-found',
  "That email doesn't match this account.":
    'error.that-email-doesnt-match-this-account',
  'Invalid passkey registration.': 'error.invalid-passkey-registration',
  'Passkey could not be verified.': 'error.passkey-could-not-be-verified',
  'Invalid passkey authentication.': 'error.invalid-passkey-authentication',
  'Passkey not recognized.': 'error.passkey-not-recognized',
  'Passkey verification failed.': 'error.passkey-verification-failed',
  'Passkey not found.': 'error.passkey-not-found',
  'Invalid client identity.': 'error.invalid-client-identity',
  'Occurrence not found.': 'error.occurrence-not-found',
  'Invalid completion to undo.': 'error.invalid-completion-to-undo',
  'This completion has changed. Refresh History before trying again.':
    'error.this-completion-has-changed-refresh-history-before-trying-again',
  'This reminder is now a note. Change its schedule before undoing completion.':
    'error.this-reminder-is-now-a-note-change-its-schedule-before-undoing-completion',
  'Invalid snooze choice.': 'error.invalid-snooze-choice',
  'Snooze time must be in the future and within one year.':
    'error.snooze-time-must-be-in-the-future-and-within-one-year',
  'Invalid checklist item.': 'error.invalid-checklist-item',
  'This reminder has no checklist.': 'error.this-reminder-has-no-checklist',
  'Checklist item not found.': 'error.checklist-item-not-found',
  'Invalid subscription payload.': 'error.invalid-subscription-payload',
  'Invalid unsubscribe payload.': 'error.invalid-unsubscribe-payload',
  'Invalid sharing list.': 'error.invalid-sharing-list',
  'You already own this reminder.': 'error.you-already-own-this-reminder',
  'This reminder changed while you were editing. Load the latest version before saving again.':
    'error.this-reminder-changed-while-you-were-editing-load-the-latest-version-before-saving-again',
  'Only a note body can be edited here.':
    'error.only-a-note-body-can-be-edited-here',
  'A checklist note is edited through its items.':
    'error.a-checklist-note-is-edited-through-its-items',
  'This text changed while you were editing. Cancel this edit to review the latest text before trying again.':
    'error.this-text-changed-while-you-were-editing-cancel-this-edit-to-review-the-latest-text-before-trying-again',
  "This reminder's checklist needs saving in the editor before items can be added to it.":
    'error.this-reminders-checklist-needs-saving-in-the-editor-before-items-can-be-added-to-it',
  'Invalid checklist order.': 'error.invalid-checklist-order',
  "This reminder's checklist needs saving in the editor before it can be reordered.":
    'error.this-reminders-checklist-needs-saving-in-the-editor-before-it-can-be-reordered',
  "This reminder's checklist needs saving in the editor before it can be edited here.":
    'error.this-reminders-checklist-needs-saving-in-the-editor-before-it-can-be-edited-here',
  'This checklist item changed while you were editing. Cancel this edit to review the latest text before trying again.':
    'error.this-checklist-item-changed-while-you-were-editing-cancel-this-edit-to-review-the-latest-text-before-trying-again',
  'Only a note is ticked off directly; a scheduled reminder is ticked per firing.':
    'error.only-a-note-is-ticked-off-directly-a-scheduled-reminder-is-ticked-per-firing',
  'Invalid checklist view state.': 'error.invalid-checklist-view-state',
  'Shared reminder not found.': 'error.shared-reminder-not-found',
  'Enter a valid email and access level.':
    'error.enter-a-valid-email-and-access-level',
  'Assigned reminders can have only one recipient.':
    'error.assigned-reminders-can-have-only-one-recipient',
  'The owner already has access.': 'error.the-owner-already-has-access',
  'You already have access.': 'error.you-already-have-access',
  'Only the owner or inviter can resend this invitation.':
    'error.only-the-owner-or-inviter-can-resend-this-invitation',
  'You can share with up to 20 people.':
    'error.you-can-share-with-up-to-20-people',
  'Invitation not found.': 'error.invitation-not-found',
  'Share not found.': 'error.share-not-found',
  'Request not found.': 'error.request-not-found',
  'Invalid search.': 'error.invalid-search',
  'Invalid or duplicate Linux artifact':
    'error.invalid-or-duplicate-linux-artifact',
  'Pick at least one time of day.': 'error.pick-at-least-one-time-of-day',
  'Pick at least one weekday.': 'error.pick-at-least-one-weekday',
  'Pick at least one day of the month.':
    'error.pick-at-least-one-day-of-the-month',
  'Set the day interval.': 'error.set-the-day-interval',
  'End date must be on or after the start date.':
    'error.end-date-must-be-on-or-after-the-start-date',
  'Add at least one item.': 'error.add-at-least-one-item',
  'Checklist items need distinct ids.':
    'error.checklist-items-need-distinct-ids',
  'Alarm reminders already ring continuously — escalation does not apply.':
    'error.alarm-reminders-already-ring-continuously-escalation-does-not-apply',
  'A note never fires — escalation does not apply.':
    'error.a-note-never-fires-escalation-does-not-apply',
  'A reminder with no due date cannot be an alarm — give it a date and time first.':
    'error.a-reminder-with-no-due-date-cannot-be-an-alarm',
  'A reminder with no due date has no deadline to miss — escalation does not apply.':
    'error.a-reminder-with-no-due-date-escalation-does-not-apply',
  'Choose one text field to update.': 'error.choose-one-text-field-to-update',
}

export const applicationErrorMessages: Readonly<Record<string, string>> = {
  'error.not-found': 'Not found.',
  'error.internal-server-error': 'Internal server error.',
  'error.request-failed': 'Request failed.',
  'error.something-went-wrong': 'Something went wrong.',
  'error.administrator-access-required': 'Administrator access required.',
  'error.sign-in-to-continue': 'Sign in to continue.',
  'error.email-delivery-is-not-configured': 'Email delivery is not configured.',
  'error.email-delivery-failed': 'Email delivery failed.',
  'error.email-delivery-is-misconfigured': 'Email delivery is misconfigured.',
  'error.too-many-signin-codes-requested-try-again-in-a-few-minutes':
    'Too many sign-in codes requested. Try again in a few minutes.',
  'error.email-invitations-are-unavailable-right-now':
    'Email invitations are unavailable right now.',
  'error.too-many-invitations-sent-try-again-later':
    'Too many invitations sent. Try again later.',
  'error.reminder-not-found': 'Reminder not found.',
  'error.passkey-challenge-expired-please-try-again':
    'Passkey challenge expired. Please try again.',
  'error.passkey-challenge-mismatch-please-try-again':
    'Passkey challenge mismatch. Please try again.',
  'error.choose-a-7day-or-30day-activity-window':
    'Choose a 7-day or 30-day activity window.',
  'error.choose-a-30day-90day-or-365day-growth-window':
    'Choose a 30-day, 90-day or 365-day growth window.',
  'error.announcement-not-found': 'Announcement not found.',
  'error.too-many-assignments-created-try-again-later':
    'Too many assignments created. Try again later.',
  'error.choose-someone-other-than-yourself':
    'Choose someone other than yourself.',
  'error.pending-assignment-not-found': 'Pending assignment not found.',
  'error.too-many-requests-try-again-later':
    'Too many requests. Try again later.',
  'error.enter-a-valid-email-address': 'Enter a valid email address.',
  'error.too-many-attempts-try-again-later':
    'Too many attempts. Try again later.',
  'error.enter-the-code-from-your-email': 'Enter the code from your email.',
  'error.that-code-is-invalid-or-expired': 'That code is invalid or expired.',
  'error.google-signin-is-not-configured': 'Google sign-in is not configured.',
  'error.invalid-google-credential': 'Invalid Google credential.',
  'error.could-not-verify-the-google-signin':
    'Could not verify the Google sign-in.',
  'error.google-account-email-is-not-verified':
    'Google account email is not verified.',
  'error.apple-signin-is-not-configured': 'Apple sign-in is not configured.',
  'error.invalid-apple-credential': 'Invalid Apple credential.',
  'error.could-not-verify-the-apple-signin':
    'Could not verify the Apple sign-in.',
  'error.apple-account-email-is-not-verified':
    'Apple account email is not verified.',
  'error.choose-a-supported-email-language':
    'Choose a supported email language.',
  'error.choose-a-valid-time-zone': 'Choose a valid time zone.',
  'error.confirm-your-email-address-to-delete-your-account':
    'Confirm your email address to delete your account.',
  'error.account-not-found': 'Account not found.',
  'error.that-email-doesnt-match-this-account':
    "That email doesn't match this account.",
  'error.invalid-passkey-registration': 'Invalid passkey registration.',
  'error.passkey-could-not-be-verified': 'Passkey could not be verified.',
  'error.invalid-passkey-authentication': 'Invalid passkey authentication.',
  'error.passkey-not-recognized': 'Passkey not recognized.',
  'error.passkey-verification-failed': 'Passkey verification failed.',
  'error.passkey-not-found': 'Passkey not found.',
  'error.invalid-client-identity': 'Invalid client identity.',
  'error.occurrence-not-found': 'Occurrence not found.',
  'error.invalid-completion-to-undo': 'Invalid completion to undo.',
  'error.this-completion-has-changed-refresh-history-before-trying-again':
    'This completion has changed. Refresh History before trying again.',
  'error.this-reminder-is-now-a-note-change-its-schedule-before-undoing-completion':
    'This reminder is now a note. Change its schedule before undoing completion.',
  'error.invalid-snooze-choice': 'Invalid snooze choice.',
  'error.snooze-time-must-be-in-the-future-and-within-one-year':
    'Snooze time must be in the future and within one year.',
  'error.invalid-checklist-item': 'Invalid checklist item.',
  'error.this-reminder-has-no-checklist': 'This reminder has no checklist.',
  'error.checklist-item-not-found': 'Checklist item not found.',
  'error.invalid-subscription-payload': 'Invalid subscription payload.',
  'error.invalid-unsubscribe-payload': 'Invalid unsubscribe payload.',
  'error.invalid-sharing-list': 'Invalid sharing list.',
  'error.you-already-own-this-reminder': 'You already own this reminder.',
  'error.this-reminder-changed-while-you-were-editing-load-the-latest-version-before-saving-again':
    'This reminder changed while you were editing. Load the latest version before saving again.',
  'error.only-a-note-body-can-be-edited-here':
    'Only a note body can be edited here.',
  'error.a-checklist-note-is-edited-through-its-items':
    'A checklist note is edited through its items.',
  'error.this-text-changed-while-you-were-editing-cancel-this-edit-to-review-the-latest-text-before-trying-again':
    'This text changed while you were editing. Cancel this edit to review the latest text before trying again.',
  'error.this-reminders-checklist-needs-saving-in-the-editor-before-items-can-be-added-to-it':
    "This reminder's checklist needs saving in the editor before items can be added to it.",
  'error.invalid-checklist-order': 'Invalid checklist order.',
  'error.this-reminders-checklist-needs-saving-in-the-editor-before-it-can-be-reordered':
    "This reminder's checklist needs saving in the editor before it can be reordered.",
  'error.this-reminders-checklist-needs-saving-in-the-editor-before-it-can-be-edited-here':
    "This reminder's checklist needs saving in the editor before it can be edited here.",
  'error.this-checklist-item-changed-while-you-were-editing-cancel-this-edit-to-review-the-latest-text-before-trying-again':
    'This checklist item changed while you were editing. Cancel this edit to review the latest text before trying again.',
  'error.only-a-note-is-ticked-off-directly-a-scheduled-reminder-is-ticked-per-firing':
    'Only a note is ticked off directly; a scheduled reminder is ticked per firing.',
  'error.invalid-checklist-view-state': 'Invalid checklist view state.',
  'error.shared-reminder-not-found': 'Shared reminder not found.',
  'error.enter-a-valid-email-and-access-level':
    'Enter a valid email and access level.',
  'error.assigned-reminders-can-have-only-one-recipient':
    'Assigned reminders can have only one recipient.',
  'error.the-owner-already-has-access': 'The owner already has access.',
  'error.you-already-have-access': 'You already have access.',
  'error.only-the-owner-or-inviter-can-resend-this-invitation':
    'Only the owner or inviter can resend this invitation.',
  'error.you-can-share-with-up-to-20-people':
    'You can share with up to 20 people.',
  'error.invitation-not-found': 'Invitation not found.',
  'error.share-not-found': 'Share not found.',
  'error.request-not-found': 'Request not found.',
  'error.invalid-search': 'Invalid search.',
  'error.invalid-or-duplicate-linux-artifact':
    'Invalid or duplicate Linux artifact',
  'error.pick-at-least-one-time-of-day': 'Pick at least one time of day.',
  'error.pick-at-least-one-weekday': 'Pick at least one weekday.',
  'error.pick-at-least-one-day-of-the-month':
    'Pick at least one day of the month.',
  'error.set-the-day-interval': 'Set the day interval.',
  'error.end-date-must-be-on-or-after-the-start-date':
    'End date must be on or after the start date.',
  'error.add-at-least-one-item': 'Add at least one item.',
  'error.checklist-items-need-distinct-ids':
    'Checklist items need distinct ids.',
  'error.alarm-reminders-already-ring-continuously-escalation-does-not-apply':
    'Alarm reminders already ring continuously — escalation does not apply.',
  'error.a-note-never-fires-escalation-does-not-apply':
    'A note never fires — escalation does not apply.',
  'error.a-reminder-with-no-due-date-cannot-be-an-alarm':
    'A reminder with no due date cannot be an alarm — give it a date and time first.',
  'error.a-reminder-with-no-due-date-escalation-does-not-apply':
    'A reminder with no due date has no deadline to miss — escalation does not apply.',
  'error.choose-one-text-field-to-update': 'Choose one text field to update.',
}

/** Resolve only own application entries; provider strings cannot select inherited object properties. */
export function applicationErrorCode(error: string): string | undefined {
  return Object.hasOwn(applicationErrorCodes, error)
    ? applicationErrorCodes[error]
    : undefined
}
