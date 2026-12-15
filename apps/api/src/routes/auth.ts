/**
 * Auth routes: passwordless email-code sign-up/sign-in, plus session lifecycle.
 *
 * - POST /api/auth/request-code: issue a one-time code (rate-limited).
 * - POST /api/auth/verify-code: verify, upsert the user, start a session.
 * - POST /api/auth/logout: revoke the current session.
 * - GET  /api/auth/me: current user or null.
 * - GET  /api/auth/me/export     : download a copy of the account's data (rate-limited).
 * - DELETE /api/auth/me: permanently delete the account and all its data.
 */
import { sessionMoveTarget } from './session-move.js'
import { Prisma } from '../generated/prisma/client.js'
import { Router } from 'express'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server'
import { COSEALG } from '@simplewebauthn/server/helpers'
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server'
import { OAuth2Client } from 'google-auth-library'
import {
  appleRedirectUri,
  appleSignInConfig,
  exchangeAppleCode,
  revokeAppleToken,
  verifyAppleIdToken,
  type AppleIdentity,
} from '../lib/apple-sign-in.js'
import {
  accountPreferencesInputSchema,
  deleteAccountSchema,
  googleLoginSchema,
  appleLoginSchema,
  passkeyListResponseSchema,
  passkeyRegisterFinishSchema,
  requestCodeSchema,
  verifyCodeSchema,
} from '@persistent/shared'
import { prisma } from '../lib/prisma.js'
import { env } from '../lib/env.js'
import {
  badRequest,
  notFound,
  tooManyRequests,
  unauthorized,
} from '../lib/http-error.js'
import { issueEmailCode, verifyEmailCode } from '../lib/email-code.js'
import {
  createSession,
  revokeSession,
  setSessionCookie,
  clearSessionCookie,
} from '../lib/auth-session.js'
import { requireUserId } from '../lib/auth-middleware.js'
import {
  RP_NAME,
  relyingParty,
  setChallengeCookie,
  clearChallengeCookie,
  requireChallenge,
} from '../lib/webauthn.js'
import { rateLimit } from '../lib/rate-limit.js'
import { isReviewAccount, isReviewLogin } from '../lib/review-access.js'
import { logger } from '../lib/logger.js'
import { toPasskey, toSessionUser } from '../lib/serializers.js'
import { claimShareInvitations } from '../lib/share-invitations.js'
import { claimPendingAssignments } from '../lib/assignments.js'
import { initialAdminGrant } from '../lib/admin-access.js'
import { broadcast } from '../lib/realtime.js'
import { changeAccountTimeZone } from '../lib/account-time-zone.js'
import {
  accountExportFileName,
  buildAccountExport,
} from '../lib/account-export.js'

export const authRouter = Router()

authRouter.post('/request-code', async (request, response) => {
  const ip = request.ip ?? 'unknown'
  if (!rateLimit(`request-code:${ip}`, 12, 15 * 60_000)) {
    throw tooManyRequests('Too many requests. Try again later.')
  }
  const parsed = requestCodeSchema.safeParse(request.body)
  if (!parsed.success) throw badRequest('Enter a valid email address.')

  // The review account's code is fixed, so there is nothing to issue or send;
  // just advance the client to the code screen. Reporting the same shape as a real
  // request keeps the account indistinguishable from any other from the outside.
  if (isReviewAccount(parsed.data.email)) {
    response.json({
      ok: true as const,
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      previewCode: null,
    })
    return
  }

  const result = await issueEmailCode(parsed.data.email, parsed.data.locale)
  response.json({
    ok: true as const,
    expiresAt: result.expiresAt.toISOString(),
    previewCode: result.previewCode,
  })
})

authRouter.post('/verify-code', async (request, response) => {
  // Codes are short and the review account's never expires, so this endpoint is
  // the one worth throttling against guessing. Generous enough that a user
  // mistyping a real code several times is unaffected.
  const verifyIp = request.ip ?? 'unknown'
  if (!rateLimit(`verify-code:${verifyIp}`, 20, 15 * 60_000)) {
    throw tooManyRequests('Too many attempts. Try again later.')
  }
  const parsed = verifyCodeSchema.safeParse(request.body)
  if (!parsed.success) throw badRequest('Enter the code from your email.')
  const { email, code, timeZone, displayName } = parsed.data

  // The review account bypasses the emailed-code table entirely (see
  // lib/review-access.ts); every other address goes through it as normal.
  const ok = isReviewLogin(email, code) || (await verifyEmailCode(email, code))
  if (!ok) throw badRequest('That code is invalid or expired.')

  // The device's zone only seeds a new account. Signing in elsewhere never moves
  // an existing account's zone: that would shift every schedule it owns to a
  // different clock without asking (Settings > Account changes it).
  const user = await prisma.user.upsert({
    where: { email },
    update: {
      ...(displayName ? { displayName } : {}),
    },
    create: {
      email,
      isAdmin: initialAdminGrant(email),
      timeZone: timeZone ?? 'UTC',
      displayName: displayName ?? null,
    },
  })

  await claimShareInvitations(user)
  await claimPendingAssignments(user)

  const session = await createSession(user.id, request)
  setSessionCookie(response, session.secret, session.expiresAt)
  response.json({ user: toSessionUser(user) })
})

const appleConfig = appleSignInConfig()

// Public config so the client knows which auth methods to offer.
authRouter.get('/config', (_request, response) => {
  response.json({
    googleClientId: env.GOOGLE_WEB_CLIENT_ID || null,
    apple: appleConfig
      ? { serviceId: appleConfig.serviceId, redirectUri: appleRedirectUri() }
      : null,
    moveTo: sessionMoveTarget(),
  })
})

const googleClient = new OAuth2Client()

// Sign in with Google: verify the ID token, upsert the user by email, start a session.
authRouter.post('/google', async (request, response) => {
  if (!env.GOOGLE_WEB_CLIENT_ID)
    throw badRequest('Google sign-in is not configured.')
  const parsed = googleLoginSchema.safeParse(request.body)
  if (!parsed.success) throw badRequest('Invalid Google credential.')

  let payload
  try {
    const ticket = await googleClient.verifyIdToken({
      idToken: parsed.data.credential,
      audience: env.GOOGLE_WEB_CLIENT_ID,
    })
    payload = ticket.getPayload()
  } catch {
    throw unauthorized('Could not verify the Google sign-in.')
  }
  if (!payload?.email || !payload.email_verified)
    throw unauthorized('Google account email is not verified.')

  const user = await prisma.user.upsert({
    where: { email: payload.email },
    // As with email codes, the device's zone only seeds a new account.
    update: {
      ...(payload.name ? { displayName: payload.name } : {}),
    },
    create: {
      email: payload.email,
      isAdmin: initialAdminGrant(payload.email),
      timeZone: parsed.data.timeZone ?? 'UTC',
      displayName: payload.name ?? null,
    },
  })

  await claimShareInvitations(user)
  await claimPendingAssignments(user)

  const session = await createSession(user.id, request)
  setSessionCookie(response, session.secret, session.expiresAt)
  response.json({ user: toSessionUser(user) })
})

/**
 * Sign in with Apple. Like Google, the verified email is the account: an Apple ID that
 * shares its real address joins the account already using it, and one that hides it
 * behind a private relay address gets an account of its own. The one-time code is
 * exchanged for the refresh token that account deletion revokes; if Apple refuses the
 * exchange, sign-in still succeeds and the failure is logged.
 */
authRouter.post('/apple', async (request, response) => {
  if (!appleConfig) throw badRequest('Apple sign-in is not configured.')
  // Each attempt fetches Apple's keys and may call Apple's token endpoint, so one
  // address gets the same allowance as email-code verification.
  if (!rateLimit(`apple-signin:${request.ip ?? 'unknown'}`, 20, 15 * 60_000)) {
    throw tooManyRequests('Too many attempts. Try again later.')
  }
  const parsed = appleLoginSchema.safeParse(request.body)
  if (!parsed.success) throw badRequest('Invalid Apple credential.')

  let identity: AppleIdentity
  try {
    identity = await verifyAppleIdToken(parsed.data.idToken, appleConfig)
  } catch {
    throw unauthorized('Could not verify the Apple sign-in.')
  }
  if (!identity.email || !identity.emailVerified)
    throw unauthorized('Apple account email is not verified.')

  const name = [parsed.data.givenName, parsed.data.familyName]
    .filter(Boolean)
    .join(' ')
  const user = await prisma.user.upsert({
    where: { email: identity.email },
    // As with email codes, the device's zone only seeds a new account.
    update: {},
    create: {
      email: identity.email,
      isAdmin: initialAdminGrant(identity.email),
      timeZone: parsed.data.timeZone ?? 'UTC',
      displayName: name || null,
    },
  })

  let refreshToken: string | null = null
  if (parsed.data.code) {
    try {
      refreshToken = await exchangeAppleCode(
        parsed.data.code,
        identity.fromApp,
        appleConfig,
      )
    } catch (error) {
      logger.warn('Apple code exchange failed; sign-in continues', {
        userId: user.id,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  await prisma.appleSignIn.upsert({
    where: {
      subject_fromApp: { subject: identity.subject, fromApp: identity.fromApp },
    },
    update: { userId: user.id, ...(refreshToken ? { refreshToken } : {}) },
    create: {
      userId: user.id,
      subject: identity.subject,
      fromApp: identity.fromApp,
      refreshToken,
    },
  })

  await claimShareInvitations(user)
  await claimPendingAssignments(user)

  const session = await createSession(user.id, request)
  setSessionCookie(response, session.secret, session.expiresAt)
  response.json({ user: toSessionUser(user) })
})

authRouter.post('/logout', async (request, response) => {
  await revokeSession(request)
  clearSessionCookie(response)
  response.json({ ok: true })
})

authRouter.get('/me', async (request, response) => {
  if (!request.userId) {
    response.json({ user: null })
    return
  }
  const user = await prisma.user.findUnique({ where: { id: request.userId } })
  response.json({ user: user ? toSessionUser(user) : null })
})

/**
 * Exports per account per hour. A full copy of an account is the most valuable thing a
 * stolen session can take, so this is far stricter than ordinary reads.
 */
const EXPORTS_PER_HOUR = 3

/**
 * Download every record the signed-in account owns, as a JSON attachment (SEC-13).
 * See `lib/account-export.ts` for what is included and what is never exported.
 */
authRouter.get('/me/export', async (request, response) => {
  const userId = requireUserId(request)
  if (!rateLimit(`account-export:${userId}`, EXPORTS_PER_HOUR, 60 * 60_000)) {
    throw tooManyRequests('Too many requests. Try again later.')
  }
  const now = new Date()
  const data = await buildAccountExport(userId, now)
  const fileName = accountExportFileName(data.account.timeZone, now)

  response.setHeader('Cache-Control', 'no-store')
  response.setHeader(
    'Content-Disposition',
    `attachment; filename="${fileName}"`,
  )
  response.type('application/json')
  response.send(`${JSON.stringify(data, null, 2)}\n`)
  logger.info('account exported', { userId })
})

/** Update the authenticated account's own preferences, only the ones the body names. */
authRouter.patch('/preferences', async (request, response) => {
  const userId = requireUserId(request)
  const parsed = accountPreferencesInputSchema.safeParse(request.body)
  if (!parsed.success) {
    // The language and the zone are the fields a person picks; anything else
    // is a malformed request from a broken client, so it gets the generic text.
    const field = (name: string) =>
      parsed.error.issues.some((issue) => issue.path[0] === name)
    if (field('emailLanguage'))
      throw badRequest('Choose a supported email language.')
    if (field('timeZone')) throw badRequest('Choose a valid time zone.')
    throw badRequest('Request failed.')
  }
  const { timeZone, ...preferences } = parsed.data
  // A new zone also moves the account's pending firings, so it goes through the
  // operation that does both; the other preferences are plain fields.
  if (timeZone) await changeAccountTimeZone(userId, timeZone)
  const user =
    Object.keys(preferences).length > 0
      ? await prisma.user.update({ where: { id: userId }, data: preferences })
      : await prisma.user.findUniqueOrThrow({ where: { id: userId } })
  // The account's other signed-in devices show these preferences too.
  broadcast(userId, { type: 'account.changed' })
  response.json({ user: toSessionUser(user) })
})

/**
 * Permanently delete the signed-in account and everything it owns.
 *
 * Every child row (Session, Passkey, Reminder, ReminderOccurrence,
 * PushSubscription) is removed by the schema's `onDelete: Cascade`, so deleting
 * the User row is sufficient and atomic. Irreversible: there is no soft-delete
 * or restore window, which is why the caller must echo their own email back.
 */
authRouter.delete('/me', async (request, response) => {
  const userId = requireUserId(request)
  const parsed = deleteAccountSchema.safeParse(request.body)
  if (!parsed.success)
    throw badRequest('Confirm your email address to delete your account.')

  const user = await prisma.user.findUnique({ where: { id: userId } })
  if (!user) throw notFound('Account not found.')
  // Guards against a mistyped confirmation deleting the wrong (i.e. this) account.
  if (parsed.data.confirmEmail !== user.email.toLowerCase()) {
    throw badRequest("That email doesn't match this account.")
  }

  const affectedAssignments = await prisma.reminderAssignment.findMany({
    where: { recipientId: userId },
    select: { creatorId: true },
  })
  // Requests this account sent disappear with it (share requests cascade with
  // its reminders; its assignments cascade with it), so the people asked must
  // drop their request cards.
  const askedShares = await prisma.shareRequest.findMany({
    where: { reminder: { userId } },
    select: { recipientId: true },
  })
  const askedAssignments = await prisma.reminderAssignment.findMany({
    where: {
      creatorId: userId,
      state: 'REQUESTED',
      recipientId: { not: null },
    },
    select: { recipientId: true },
  })

  // Read before the rows cascade away with the account; revoked once it is gone.
  const appleTokens = await prisma.appleSignIn.findMany({
    where: { userId, refreshToken: { not: null } },
    select: { refreshToken: true, fromApp: true },
  })

  // EmailCode is keyed by email address, not userId, so it has no cascade:
  // clear it explicitly or the address outlives the account it identified.
  await prisma.$transaction([
    prisma.emailCode.deleteMany({ where: { email: user.email } }),
    prisma.reminderAssignment.updateMany({
      where: { recipientId: userId, state: 'ACTIVE' },
      data: { state: 'DECLINED', declinedAt: new Date() },
    }),
    // An unanswered assignment request ends as declined too, so its creator is
    // not left waiting on an account that no longer exists.
    prisma.reminderAssignment.updateMany({
      where: { recipientId: userId, state: 'REQUESTED' },
      data: { state: 'DECLINED', declinedAt: new Date(), draft: Prisma.DbNull },
    }),
    prisma.reminderAssignment.updateMany({
      where: { recipientId: userId },
      data: { recipientEmail: '(deleted account)' },
    }),
    prisma.shareRecipient.deleteMany({
      where: { email: user.email.toLowerCase() },
    }),
    prisma.user.delete({ where: { id: userId } }),
  ])
  for (const assignment of affectedAssignments) {
    broadcast(assignment.creatorId, { type: 'assignment.changed' })
  }
  const askedIds = new Set(
    [...askedShares, ...askedAssignments].flatMap((asked) =>
      asked.recipientId ? [asked.recipientId] : [],
    ),
  )
  for (const recipientId of askedIds) {
    broadcast(recipientId, { type: 'request.changed' })
  }
  // Apple requires an app that offers Sign in with Apple to revoke its tokens when the
  // account is deleted. The account is already gone either way; a refusal is logged.
  if (appleConfig) {
    for (const { refreshToken, fromApp } of appleTokens) {
      if (!refreshToken) continue
      await revokeAppleToken(refreshToken, fromApp, appleConfig).catch(
        (error: unknown) =>
          logger.warn('Apple token revocation failed after account deletion', {
            userId,
            error: error instanceof Error ? error.message : String(error),
          }),
      )
    }
  }
  clearSessionCookie(response)
  // Irreversible and user-initiated: worth an operational record, but it is a
  // successful action rather than a failure, so info rather than warn.
  logger.info('account deleted', { userId })
  response.json({ ok: true })
})

// --- Passkeys (WebAuthn) ----------------------------------------------------

// The passkey algorithms offered at registration and accepted when verifying it.
// SimpleWebAuthn 14 puts the post-quantum ML-DSA-44 first whenever the runtime has
// it, and Node 24 has it only as an experimental Web Crypto feature, so a passkey
// minted with it would depend on an API that may still change. This keeps the
// SimpleWebAuthn 13 list; drop it to opt into ML-DSA once Node's support is stable.
const PASSKEY_ALGORITHMS = [COSEALG.EdDSA, COSEALG.ES256, COSEALG.RS256]

// SimpleWebAuthn 14 types credential-descriptor transports as plain strings, so the
// stored CSV is passed through as-is; the browser ignores values it does not know.
function csvToTransports(csv: string | null): string[] | undefined {
  if (!csv) return undefined
  const list = csv
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return list.length ? list : undefined
}

function transportsToCsv(transports?: readonly string[]): string | null {
  return transports && transports.length ? transports.join(',') : null
}

// Begin registering a passkey for the signed-in user.
authRouter.post('/passkey/register/options', async (request, response) => {
  const userId = requireUserId(request)
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    include: { passkeys: { select: { credentialId: true, transports: true } } },
  })
  const rp = relyingParty()
  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: rp.id,
    userName: user.email,
    userDisplayName: user.displayName ?? user.email,
    userID: new TextEncoder().encode(user.id),
    attestationType: 'none',
    supportedAlgorithmIDs: PASSKEY_ALGORITHMS,
    authenticatorSelection: {
      residentKey: 'required',
      userVerification: 'preferred',
    },
    excludeCredentials: user.passkeys.map((p) => ({
      id: p.credentialId,
      transports: csvToTransports(p.transports),
    })),
  })
  setChallengeCookie(response, 'registration', options.challenge)
  response.json({ options })
})

// Finish registration: verify the attestation and store the credential.
authRouter.post('/passkey/register/verify', async (request, response) => {
  const userId = requireUserId(request)
  const parsed = passkeyRegisterFinishSchema.safeParse(request.body)
  if (!parsed.success) throw badRequest('Invalid passkey registration.')

  const rp = relyingParty()
  const verification = await verifyRegistrationResponse({
    response: parsed.data.response as RegistrationResponseJSON,
    expectedChallenge: requireChallenge(request, 'registration'),
    expectedOrigin: rp.origins,
    expectedRPID: rp.id,
    requireUserVerification: false,
    supportedAlgorithmIDs: PASSKEY_ALGORITHMS,
  })
  if (!verification.verified || !verification.registrationInfo)
    throw badRequest('Passkey could not be verified.')

  const { credential, credentialBackedUp } = verification.registrationInfo
  await prisma.passkey.create({
    data: {
      userId,
      credentialId: credential.id,
      publicKey: Buffer.from(credential.publicKey),
      counter: credential.counter,
      transports: transportsToCsv(credential.transports),
      aaguid: verification.registrationInfo.aaguid,
      backedUp: credentialBackedUp,
      name: parsed.data.name ?? null,
    },
  })
  clearChallengeCookie(response)
  response.status(201).json({ ok: true })
})

// Begin a passwordless sign-in with a discoverable passkey.
authRouter.post('/passkey/authenticate/options', async (_request, response) => {
  const rp = relyingParty()
  const options = await generateAuthenticationOptions({
    rpID: rp.id,
    userVerification: 'preferred',
  })
  setChallengeCookie(response, 'authentication', options.challenge)
  response.json({ options })
})

// Finish sign-in: verify the assertion against the stored credential, start a session.
authRouter.post('/passkey/authenticate/verify', async (request, response) => {
  const assertion = (request.body as { response?: unknown })?.response as
    AuthenticationResponseJSON | undefined
  if (!assertion?.id) throw badRequest('Invalid passkey authentication.')

  const stored = await prisma.passkey.findUnique({
    where: { credentialId: assertion.id },
    include: { user: true },
  })
  if (!stored) throw unauthorized('Passkey not recognized.')

  const rp = relyingParty()
  const verification = await verifyAuthenticationResponse({
    response: assertion,
    expectedChallenge: requireChallenge(request, 'authentication'),
    expectedOrigin: rp.origins,
    expectedRPID: rp.id,
    credential: {
      id: stored.credentialId,
      publicKey: new Uint8Array(stored.publicKey),
      counter: stored.counter,
      transports: csvToTransports(stored.transports),
    },
    requireUserVerification: false,
  })
  if (!verification.verified) throw unauthorized('Passkey verification failed.')

  await prisma.passkey.update({
    where: { id: stored.id },
    data: {
      counter: verification.authenticationInfo.newCounter,
      lastUsedAt: new Date(),
    },
  })

  const session = await createSession(stored.userId, request)
  setSessionCookie(response, session.secret, session.expiresAt)
  clearChallengeCookie(response)
  response.json({ user: toSessionUser(stored.user) })
})

// List / remove the signed-in user's passkeys.
authRouter.get('/passkeys', async (request, response) => {
  const userId = requireUserId(request)
  const passkeys = await prisma.passkey.findMany({
    where: { userId },
    orderBy: [{ lastUsedAt: 'desc' }, { createdAt: 'desc' }],
  })
  response.json(
    passkeyListResponseSchema.parse({ passkeys: passkeys.map(toPasskey) }),
  )
})

authRouter.delete('/passkeys/:id', async (request, response) => {
  const userId = requireUserId(request)
  const existing = await prisma.passkey.findFirst({
    where: { id: request.params.id, userId },
  })
  if (!existing) throw notFound('Passkey not found.')
  await prisma.passkey.delete({ where: { id: existing.id } })
  response.json({ ok: true })
})
