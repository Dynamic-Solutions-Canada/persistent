/**
 * Side padding for the reminder reading dialog's contents. The dialog
 * (`components/ReminderDialogs.tsx`) insets everything by this much so the
 * reminder, Snooze and Done included, sits visibly inside Edit/Share/Close; each
 * reading view pulls its heading (title and the line under it) back out by the
 * same amount with `readingHeadingOutdent`, so only the contents are inset.
 */
export const readingDialogInset = { xs: 2, sm: 2.5 } as const

/**
 * The reading dialog's own padding (`ModalDialog` `p`). Its scroll area reaches
 * out over this padding so checklist drag handles and remove buttons, which hang
 * outside the contents, are not clipped.
 */
export const readingDialogPadding = { xs: 2, sm: 3 } as const

/** Margin that cancels `readingDialogInset` for a reading view's heading. */
export const readingHeadingOutdent = {
  mx: { xs: -readingDialogInset.xs, sm: -readingDialogInset.sm },
} as const
