/** Map a validated reminder input to Prisma columns for both owner and assignee creation. */
import type { Prisma } from '../generated/prisma/client.js'
import { reminderInputSchema } from '@persistent/shared'

/**
 * Keep ownership outside this mapping so callers choose the actual reminder owner.
 *
 * `confirmDone` is carried only when the input states it. Left out, a create takes
 * the column default unless its caller supplies the owner's account default, and
 * an update leaves the stored value alone.
 */
export function toReminderData(
  input: ReturnType<typeof reminderInputSchema.parse>,
): Omit<Prisma.ReminderUncheckedCreateInput, 'userId'> {
  return {
    title: input.title,
    details: input.details ?? null,
    type: input.type,
    typeData: input.typeData as Prisma.InputJsonValue,
    schedule: input.schedule as unknown as Prisma.InputJsonValue,
    persistence: input.persistence,
    soundIntervalSeconds: input.soundIntervalSeconds,
    sounds: input.sounds as unknown as Prisma.InputJsonValue,
    shadeProminence: input.shadeProminence,
    ...(input.confirmDone === undefined
      ? {}
      : { confirmDone: input.confirmDone }),
    escalateAfterMinutes: input.escalateAfterMinutes,
    escalateAtTime: input.escalateAtTime,
    escalateEmail: input.escalateEmail,
    escalateEmailMessage: input.escalateEmailMessage,
    escalateEmailAfterMinutes: input.escalateEmailAfterMinutes,
    active: input.active,
    startDate: input.startDate,
    endDate: input.endDate,
    // A note owns checklist ticks; scheduled firings own their own ticks.
    ...(input.schedule.kind === 'never' ? {} : { checkedItems: [] }),
  }
}
