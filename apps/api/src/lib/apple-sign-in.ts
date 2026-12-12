/**
 * Sign in with Apple: verifying the identity token the web popup returns, exchanging its
 * one-time code for a refresh token, and revoking that token when the account is deleted.
 *
 * Apple signs identity tokens with keys published at its JWKS endpoint; the audience is our
 * Services ID. Calls to Apple's token and revoke endpoints authenticate with a short-lived
 * client secret: an ES256 JWT signed with the Sign in with Apple key. The refresh token is
 * kept only for revocation, which App Review requires of any app that offers Sign in with
 * Apple and lets an account be deleted. Nothing here logs a token, code or key.
 */
import { readFileSync } from 'node:fs'
import {
  SignJWT,
  createRemoteJWKSet,
  importPKCS8,
  jwtVerify,
  type JWTPayload,
} from 'jose'
import { env, publicAppUrl } from './env.js'

const APPLE_ISSUER = 'https://appleid.apple.com'
const APPLE_KEYS = createRemoteJWKSet(new URL(`${APPLE_ISSUER}/auth/keys`))

/** Everything Sign in with Apple needs, or null when it is not configured. */
export interface AppleSignInConfig {
  serviceId: string
  teamId: string
  keyId: string
  keyFile: string
}

export function appleSignInConfig(): AppleSignInConfig | null {
  const {
    APPLE_SIGN_IN_SERVICE_ID: serviceId,
    APPLE_TEAM_ID: teamId,
    APPLE_SIGN_IN_KEY_ID: keyId,
    APPLE_SIGN_IN_KEY_FILE: keyFile,
  } = env
  if (!serviceId || !teamId || !keyId || !keyFile) return null
  return { serviceId, teamId, keyId, keyFile }
}

/**
 * The Return URL registered for the Services ID. The popup flow hands its result back by
 * message rather than navigating there, but Apple still requires a registered https URL.
 */
export function appleRedirectUri(): string {
  return `${publicAppUrl}/`
}

/** The claims Persistent reads from a verified Apple identity token. */
export interface AppleIdentity {
  subject: string
  email: string | null
  emailVerified: boolean
}

/** Apple sends `email_verified` as a boolean or as the string "true". */
function isTrue(value: unknown): boolean {
  return value === true || value === 'true'
}

/** Verify an identity token's signature, issuer, audience and expiry. Throws when it fails. */
export async function verifyAppleIdToken(
  idToken: string,
  config: AppleSignInConfig,
  keys: Parameters<typeof jwtVerify>[1] = APPLE_KEYS,
): Promise<AppleIdentity> {
  const { payload } = await jwtVerify(idToken, keys, {
    issuer: APPLE_ISSUER,
    audience: config.serviceId,
  })
  return identityFrom(payload)
}

export function identityFrom(payload: JWTPayload): AppleIdentity {
  if (!payload.sub) throw new Error('Apple identity token has no subject')
  const email = typeof payload.email === 'string' ? payload.email : null
  return {
    subject: payload.sub,
    email: email ? email.toLowerCase() : null,
    emailVerified: isTrue(payload.email_verified),
  }
}

/** The client secret for Apple's token and revoke endpoints, valid for five minutes. */
export async function appleClientSecret(
  config: AppleSignInConfig,
  now = new Date(),
  readKey: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): Promise<string> {
  const key = await importPKCS8(readKey(config.keyFile), 'ES256')
  const issuedAt = Math.floor(now.getTime() / 1000)
  return new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: config.keyId })
    .setIssuer(config.teamId)
    .setSubject(config.serviceId)
    .setAudience(APPLE_ISSUER)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + 300)
    .sign(key)
}

type Fetch = typeof fetch

/** Exchange the popup's one-time code for a refresh token. Throws on any refusal. */
export async function exchangeAppleCode(
  code: string,
  config: AppleSignInConfig,
  request: Fetch = fetch,
): Promise<string> {
  const response = await request(`${APPLE_ISSUER}/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.serviceId,
      client_secret: await appleClientSecret(config),
      code,
      grant_type: 'authorization_code',
      redirect_uri: appleRedirectUri(),
    }),
  })
  if (!response.ok)
    throw new Error(`Apple token exchange failed (${response.status})`)
  const body = (await response.json()) as { refresh_token?: unknown }
  if (typeof body.refresh_token !== 'string')
    throw new Error('Apple token exchange returned no refresh token')
  return body.refresh_token
}

/** Revoke a refresh token, ending this app's access to the Apple ID. Throws on refusal. */
export async function revokeAppleToken(
  refreshToken: string,
  config: AppleSignInConfig,
  request: Fetch = fetch,
): Promise<void> {
  const response = await request(`${APPLE_ISSUER}/auth/revoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.serviceId,
      client_secret: await appleClientSecret(config),
      token: refreshToken,
      token_type_hint: 'refresh_token',
    }),
  })
  if (!response.ok)
    throw new Error(`Apple token revocation failed (${response.status})`)
}
