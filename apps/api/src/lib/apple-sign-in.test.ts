/**
 * Apple's identity tokens are trusted only with the right signer, issuer and audience, and
 * the token and revoke calls authenticate with a client secret Apple can verify. A local
 * key pair stands in for Apple's published keys and for the Sign in with Apple key.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  SignJWT,
  createLocalJWKSet,
  decodeProtectedHeader,
  exportJWK,
  exportPKCS8,
  generateKeyPair,
  jwtVerify,
} from 'jose'

process.env.DATABASE_URL ??= 'postgresql://unit:unit@127.0.0.1:9/unit_test'
const {
  appleClientSecret,
  exchangeAppleCode,
  identityFrom,
  revokeAppleToken,
  verifyAppleIdToken,
} = await import('./apple-sign-in.js')

const config = {
  serviceId: 'ca.dynamicsolutions.persistent.web',
  teamId: 'G2YFY823CJ',
  keyId: 'ABCDE12345',
  keyFile: '/unused',
}

const apple = await generateKeyPair('RS256')
const keys = createLocalJWKSet({
  keys: [{ ...(await exportJWK(apple.publicKey)), kid: 'apple', alg: 'RS256' }],
})

function idToken(claims: Record<string, unknown>, audience = config.serviceId) {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid: 'apple' })
    .setIssuer('https://appleid.apple.com')
    .setAudience(audience)
    .setSubject('001234.apple-subject')
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(apple.privateKey)
}

test('a genuine identity token yields the subject and a lower-cased verified email', async () => {
  const identity = await verifyAppleIdToken(
    await idToken({
      email: 'Someone@PrivateRelay.AppleID.com',
      email_verified: 'true',
    }),
    config,
    keys,
  )
  assert.deepEqual(identity, {
    subject: '001234.apple-subject',
    email: 'someone@privaterelay.appleid.com',
    emailVerified: true,
    fromApp: false,
  })
})

test('a token issued to the iOS app is accepted and marked as its own', async () => {
  const identity = await verifyAppleIdToken(
    await idToken({ email: 'a@example.com' }, 'ca.dynamicsolutions.persistent'),
    config,
    keys,
  )
  assert.equal(identity.fromApp, true)
})

test('a token for another audience or from another signer is refused', async () => {
  await assert.rejects(
    verifyAppleIdToken(
      await idToken({ email: 'a@example.com' }, 'someone.else'),
      config,
      keys,
    ),
  )
  const stranger = await generateKeyPair('RS256')
  const forged = await new SignJWT({ email: 'a@example.com' })
    .setProtectedHeader({ alg: 'RS256', kid: 'apple' })
    .setIssuer('https://appleid.apple.com')
    .setAudience(config.serviceId)
    .setSubject('x')
    .setExpirationTime('10m')
    .sign(stranger.privateKey)
  await assert.rejects(verifyAppleIdToken(forged, config, keys))
})

test('an unverified or missing email is reported as such', () => {
  assert.equal(identityFrom({ sub: 's', email: 'a@b.c' }).emailVerified, false)
  assert.equal(identityFrom({ sub: 's', email_verified: true }).email, null)
  assert.throws(() => identityFrom({ email: 'a@b.c' }))
})

test('the client secret is an ES256 JWT for Apple, from the team, about the Services ID', async () => {
  const key = await generateKeyPair('ES256', { extractable: true })
  const pem = await exportPKCS8(key.privateKey)
  const now = new Date('2026-12-11T12:00:00Z')
  const secret = await appleClientSecret(config, false, now, () => pem)
  assert.equal(decodeProtectedHeader(secret).kid, config.keyId)
  const { payload } = await jwtVerify(secret, key.publicKey, {
    issuer: config.teamId,
    audience: 'https://appleid.apple.com',
    subject: config.serviceId,
    currentDate: now,
  })
  assert.equal(payload.exp! - payload.iat!, 300)
})

test('code exchange and revocation post the expected forms and surface refusals', async () => {
  const key = await generateKeyPair('ES256', { extractable: true })
  const pem = await exportPKCS8(key.privateKey)
  const { writeFileSync, mkdtempSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const keyFile = join(mkdtempSync(join(tmpdir(), 'apple-')), 'key.p8')
  writeFileSync(keyFile, pem)
  const withKey = { ...config, keyFile }

  const calls: Array<{ url: string; form: URLSearchParams }> = []
  const respond =
    (status: number, body: unknown): typeof fetch =>
    async (url, init) => {
      calls.push({ url: String(url), form: init!.body as URLSearchParams })
      return new Response(JSON.stringify(body), { status })
    }

  const token = await exchangeAppleCode(
    'one-time-code',
    false,
    withKey,
    respond(200, { refresh_token: 'r-token' }),
  )
  assert.equal(token, 'r-token')
  assert.equal(calls[0]!.url, 'https://appleid.apple.com/auth/token')
  assert.equal(calls[0]!.form.get('grant_type'), 'authorization_code')
  assert.equal(calls[0]!.form.get('client_id'), config.serviceId)
  assert.ok(calls[0]!.form.get('client_secret'))

  await revokeAppleToken('r-token', false, withKey, respond(200, {}))
  assert.equal(calls[1]!.url, 'https://appleid.apple.com/auth/revoke')
  assert.equal(calls[1]!.form.get('token_type_hint'), 'refresh_token')

  // The app's own client, and no Return URL: Apple refuses its code otherwise.
  await exchangeAppleCode(
    'app-code',
    true,
    withKey,
    respond(200, { refresh_token: 'app-token' }),
  )
  assert.equal(
    calls[2]!.form.get('client_id'),
    'ca.dynamicsolutions.persistent',
  )
  assert.equal(calls[2]!.form.has('redirect_uri'), false)
  await revokeAppleToken('app-token', true, withKey, respond(200, {}))
  assert.equal(
    calls[3]!.form.get('client_id'),
    'ca.dynamicsolutions.persistent',
  )

  await assert.rejects(
    exchangeAppleCode(
      'bad',
      false,
      withKey,
      respond(400, { error: 'invalid_grant' }),
    ),
  )
  await assert.rejects(revokeAppleToken('r', false, withKey, respond(500, {})))
})
