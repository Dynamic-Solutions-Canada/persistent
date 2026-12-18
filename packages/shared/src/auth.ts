/**
 * Auth contracts: passwordless email one-time-code sign-in/sign-up.
 *
 * Requesting a code for any email both registers (first time) and signs in
 * (returning), so email verification is inherent and there are no passwords to
 * reset. See docs/auth-architecture.md.
 */
import { z } from 'zod'
import { localeSchema } from './locales.js'
import { signInTimeZoneSchema, timeZoneSchema } from './time-zone.js'

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email().max(254))

/** Body for POST /api/auth/request-code. */
export const requestCodeSchema = z.object({
  email: emailSchema,
  /** Device language for this verification message only; never changes an existing account preference. */
  locale: localeSchema.optional(),
})
export type RequestCodeInput = z.infer<typeof requestCodeSchema>

/** Response for POST /api/auth/request-code. `previewCode` is non-null only in demo mode. */
export const requestCodeResponseSchema = z.object({
  ok: z.literal(true),
  expiresAt: z.iso.datetime(),
  previewCode: z.string().nullable(),
})
export type RequestCodeResponse = z.infer<typeof requestCodeResponseSchema>

/** Body for POST /api/auth/verify-code. */
export const verifyCodeSchema = z.object({
  email: emailSchema,
  // Emailed codes are 6 digits; the ceiling is generous because the app-store
  // review account signs in with a long fixed code (see review-access.ts), which a
  // 12-char cap would reject before the server ever looked at it.
  code: z.string().trim().min(4).max(64),
  // The device's zone, which a new account starts in. Signing in to an existing
  // account never changes its zone (Settings > Account does).
  timeZone: signInTimeZoneSchema,
  displayName: z.string().trim().max(120).optional(),
})
export type VerifyCodeInput = z.infer<typeof verifyCodeSchema>

/** The authenticated user as surfaced to the client (never includes secrets). */
export const sessionUserSchema = z.object({
  id: z.string(),
  email: z.string(),
  displayName: z.string().nullable(),
  timeZone: z.string(),
  /** Optional for profiles written by older servers and offline clients. */
  emailLanguage: localeSchema.optional(),
  /** What a new reminder's double-confirm starts as. Absent (older server) means on. */
  confirmDoneDefault: z.boolean().optional(),
  // Older clients and saved profiles omit this; omission grants no admin access.
  isAdmin: z.boolean().optional(),
  createdAt: z.iso.datetime(),
})
export type SessionUser = z.infer<typeof sessionUserSchema>

/**
 * Body for PATCH /api/auth/preferences: the account-owned preferences, each
 * changed only by an explicit authenticated write. A request names the ones it is
 * changing and leaves the rest alone.
 */
export const accountPreferencesInputSchema = z
  .object({
    emailLanguage: localeSchema,
    confirmDoneDefault: z.boolean(),
    /** The zone every schedule the account owns is read in. */
    timeZone: timeZoneSchema,
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Name at least one preference to change.',
  })
export type AccountPreferencesInput = z.infer<
  typeof accountPreferencesInputSchema
>

/** Response for /api/auth/me and successful verify-code. */
export const authStateSchema = z.object({
  user: sessionUserSchema.nullable(),
})
export type AuthState = z.infer<typeof authStateSchema>

/** Public auth config the client reads to decide which methods to offer. */
export const authConfigSchema = z.object({
  googleClientId: z.string().nullable(),
  /**
   * The public origin a page on the original address should move to, or null when moving is
   * off. Optional so an older server's config still parses.
   */
  moveTo: z.string().nullable().optional(),
  /**
   * Sign in with Apple's web settings, or null when the server has no Apple key. Optional
   * so an older server's config still parses.
   */
  apple: z
    .object({ serviceId: z.string(), redirectUri: z.string() })
    .nullable()
    .optional(),
})
export type AuthConfig = z.infer<typeof authConfigSchema>

/** Body for POST /api/auth/google: a Google ID token (JWT credential). */
export const googleLoginSchema = z.object({
  credential: z.string().min(1),
  timeZone: signInTimeZoneSchema,
})
export type GoogleLoginInput = z.infer<typeof googleLoginSchema>

/**
 * What the web's Sign in with Apple popup hands back: the ID token, the one-time
 * authorization code (exchanged for the token revoked on account deletion), and the
 * name Apple shares only on the very first sign-in.
 */
export const appleLoginSchema = z.object({
  idToken: z.string().min(1).max(8192),
  code: z.string().min(1).max(1024).optional(),
  givenName: z.string().trim().max(100).optional(),
  familyName: z.string().trim().max(100).optional(),
  timeZone: signInTimeZoneSchema,
})
export type AppleLoginInput = z.infer<typeof appleLoginSchema>

// --- Signing a desktop app in through the browser ---

/** A random token or its SHA-256 hash, in unpadded base64url (32 bytes). */
const handoffTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)

/**
 * What a desktop app asks the browser for, carried in the `/desktop-sign-in` query string and
 * posted back on approval. The browser returns the code only to this computer's loopback
 * address at `port`; `challenge` is the hash of a secret the app keeps, and `state` lets the
 * app recognise its own request.
 */
export const browserSignInRequestSchema = z.object({
  port: z.coerce.number().int().min(1024).max(65535),
  state: handoffTokenSchema,
  challenge: handoffTokenSchema,
})
export type BrowserSignInRequest = z.infer<typeof browserSignInRequestSchema>

/** Response for POST /api/auth/desktop/approve: the loopback URL to leave for. */
export interface BrowserSignInApproval {
  redirectTo: string
}

/** Body for POST /api/auth/desktop/complete, sent by the page inside the desktop app. */
export const browserSignInCompleteSchema = z.object({
  code: handoffTokenSchema,
  verifier: handoffTokenSchema,
})
export type BrowserSignInComplete = z.infer<typeof browserSignInCompleteSchema>

// --- Passkeys (WebAuthn) ---

/** A registered passkey as surfaced to the client (no key material). */
export const passkeyInfoSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  aaguid: z.string().nullable(),
  transports: z.array(z.string()),
  backedUp: z.boolean(),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
})
export type PasskeyInfo = z.infer<typeof passkeyInfoSchema>

export const passkeyListResponseSchema = z.object({
  passkeys: z.array(passkeyInfoSchema),
})
export type PasskeyListResponse = z.infer<typeof passkeyListResponseSchema>

/** Optional nickname when finishing a passkey registration. */
export const passkeyRegisterFinishSchema = z.object({
  response: z.unknown(),
  name: z.string().trim().max(60).optional(),
})

/**
 * Body for DELETE /api/auth/me: permanent account deletion.
 *
 * The caller must echo back their own email address. Deletion is irreversible
 * and cascades to every reminder, occurrence, session, passkey, and push
 * subscription, so a session cookie alone is deliberately not enough to trigger
 * it. Required by Google Play's data-deletion policy.
 */
export const deleteAccountSchema = z.object({
  confirmEmail: emailSchema,
})
export type DeleteAccountInput = z.infer<typeof deleteAccountSchema>
