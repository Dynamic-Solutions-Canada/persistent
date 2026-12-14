/**
 * Which of a user's push registrations may receive a push.
 *
 * A registration belongs to the session that made it. Once that session is revoked or
 * expired, the device is signed out (or never came back within the session's sliding
 * week), so it must not be sent the account's reminders. Registrations made before
 * sessions were recorded (`sessionId` null) stay deliverable until their device registers
 * again and gains one.
 */
import type { PushKind } from '../../generated/prisma/client.js'
import { prisma } from '../prisma.js'

/**
 * The user's registrations of the given kinds whose session is still live.
 *
 * @param userId the account the push is for.
 * @param kinds the delivery services the caller sends through.
 * @param now the instant sessions are judged at; injectable for tests.
 */
export async function deliverableSubscriptions(
  userId: string,
  kinds: PushKind[],
  now: Date = new Date(),
) {
  return prisma.pushSubscription.findMany({
    where: {
      userId,
      kind: { in: kinds },
      OR: [
        { sessionId: null },
        { session: { revokedAt: null, expiresAt: { gt: now } } },
      ],
    },
    select: { kind: true, endpoint: true, locale: true },
  })
}
