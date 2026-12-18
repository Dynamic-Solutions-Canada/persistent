/**
 * Single-use codes that hand a signed-in user from one client to another: between the two web
 * addresses (`session-move.ts`) and from the browser to a desktop app (`browser-sign-in.ts`).
 *
 * A code is bound to the SHA-256 hash of a secret that only the receiving client holds, so one
 * read from a URL, a log or browser history is useless on its own. Codes are kept in memory,
 * hashed, because the API runs as a single container: a restart only costs that one handoff.
 */
import crypto from 'node:crypto'

/** SHA-256 in base64url, for the bound secrets and the stored codes. */
export function hashToken(value: string): string {
  return crypto.createHash('sha256').update(value).digest('base64url')
}

/** A new random token for a secret or a code. */
export function newToken(): string {
  return crypto.randomBytes(32).toString('base64url')
}

/** Whether a value has the shape of `hashToken`'s result. */
export function isTokenHash(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
}

interface PendingCode {
  userId: string
  secretHash: string
  expiresAt: number
}

/** One flow's outstanding codes. Each flow has its own, so a code never works in another. */
export class HandoffCodes {
  /** Pending handoffs by the code's hash. */
  private readonly pending = new Map<string, PendingCode>()

  /** @param ttlMs How long a code stays usable. */
  constructor(private readonly ttlMs: number) {}

  /**
   * Create a single-use code for a user.
   *
   * @param secretHash `hashToken` of the secret the receiving client will present.
   * @returns the code to send; only its hash is kept.
   */
  issue(userId: string, secretHash: string, now = Date.now()): string {
    this.pruneExpired(now)
    const code = newToken()
    this.pending.set(hashToken(code), {
      userId,
      secretHash,
      expiresAt: now + this.ttlMs,
    })
    return code
  }

  /**
   * Consume a code: the user it was issued for, or null.
   *
   * The code is removed whatever the outcome, so it never works twice. It succeeds only when
   * it is unexpired and was bound to the hash of `secret`.
   */
  consume(code: string, secret: string, now = Date.now()): string | null {
    const key = hashToken(code)
    const pending = this.pending.get(key)
    this.pending.delete(key)
    if (!pending || pending.expiresAt <= now) return null

    const expected = Buffer.from(pending.secretHash)
    const actual = Buffer.from(hashToken(secret))
    if (expected.length !== actual.length) return null
    if (!crypto.timingSafeEqual(expected, actual)) return null

    return pending.userId
  }

  /** Drop expired codes so the map cannot grow without bound. */
  private pruneExpired(now: number): void {
    for (const [key, pending] of this.pending) {
      if (pending.expiresAt <= now) this.pending.delete(key)
    }
  }
}
