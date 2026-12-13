/**
 * Centralized environment access. Feature code imports `env` from here instead
 * of reading `process.env` directly, so config is validated and typed in one
 * place. Mirrors printstream's env pattern.
 */
import 'dotenv/config'
import { z } from 'zod'

const booleanish = z
  .string()
  .optional()
  .transform((value) => value === 'true' || value === '1')

/**
 * Treat an empty/whitespace-only value as "not set" before validating.
 *
 * Compose passes optional config as `${VAR:-}`, which is an empty string rather
 * than an absent variable, so a validator like `.email()` would otherwise fail on
 * a deployment that simply hasn't configured that feature.
 */
function blankToUndefined<T extends z.ZodType>(schema: T) {
  return z.preprocess((value) => {
    if (typeof value === 'string' && value.trim() === '') return undefined
    return value
  }, schema.optional())
}

const envSchema = z.object({
  NODE_ENV: z.string().default('development'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  API_PORT: z.coerce.number().int().positive().default(4000),
  CLIENT_ORIGIN: z.string().default('http://localhost:5173'),
  // The passkey relying-party id (a host name). Existing passkeys are bound to it for good,
  // so it must not follow the first CLIENT_ORIGIN when the public address moves: production
  // pins it to the original host, and lib/webauthn.ts lets the other origins use it through
  // WebAuthn Related Origin Requests. Unset means the first CLIENT_ORIGIN's host name.
  WEBAUTHN_RP_ID: blankToUndefined(z.string()),
  // The public origin signed-in pages on the original address move to without signing in
  // again (routes/session-move.ts). Must be one of the https origins in CLIENT_ORIGIN, with
  // exactly one other to move from; unset, or anything else, leaves every page where it is.
  MOVE_SESSIONS_TO: blankToUndefined(
    z.url('MOVE_SESSIONS_TO must be an origin'),
  ),
  DEMO_MODE: booleanish,
  // In production a single container can serve the built web app from this dir
  // (same origin as the API). Unset in dev, where Vite serves the web.
  WEB_DIST_DIR: z.string().optional(),

  CLOUDFLARE_EMAIL_ACCOUNT_ID: z.string().optional(),
  CLOUDFLARE_EMAIL_API_TOKEN: z.string().optional(),
  CLOUDFLARE_EMAIL_FROM_EMAIL: z.string().optional(),
  CLOUDFLARE_EMAIL_FROM_NAME: z.string().optional(),

  FCM_SERVICE_ACCOUNT_FILE: z.string().optional(),
  FCM_PROJECT_ID: z.string().optional(),

  // Google OAuth WEB client id. When set, "Continue with Google" is offered and
  // ID tokens are verified against it (it's also the native serverClientId). The
  // Android client id only needs to exist in the Cloud project (package + SHA-1);
  // it isn't read here. Empty disables Google login.
  GOOGLE_WEB_CLIENT_ID: z.string().optional(),
  // Sign in with Apple (lib/apple-sign-in.ts). Offered only when all four are set: the
  // Services ID the web flow signs in to (the ID token's audience), the Apple developer
  // team, and the Sign in with Apple key's ID and .p8 file, which sign the client
  // secret used to exchange and revoke tokens. The key file is mounted like the FCM one.
  APPLE_SIGN_IN_SERVICE_ID: blankToUndefined(z.string()),
  APPLE_TEAM_ID: blankToUndefined(
    z
      .string()
      .regex(
        /^[A-Z0-9]{10}$/,
        'APPLE_TEAM_ID must be the 10-character team ID',
      ),
  ),
  APPLE_SIGN_IN_KEY_ID: blankToUndefined(
    z
      .string()
      .regex(
        /^[A-Z0-9]{10}$/,
        'APPLE_SIGN_IN_KEY_ID must be the 10-character key ID',
      ),
  ),
  APPLE_SIGN_IN_KEY_FILE: blankToUndefined(z.string()),
  // Push to the iOS app (lib/delivery/apns-push.ts): an APNs key's ID and .p8 file, used with
  // APPLE_TEAM_ID. Both unset -> no iOS push; the app still arms its own alarms.
  APNS_KEY_ID: blankToUndefined(
    z
      .string()
      .regex(/^[A-Z0-9]{10}$/, 'APNS_KEY_ID must be the 10-character key ID'),
  ),
  APNS_KEY_FILE: blankToUndefined(z.string()),
  // Self-hosted, cookieless Umami (lib/analytics.ts). Analytics is on only when both are set;
  // otherwise the web app loads no tracker and the CSP names no analytics host.
  UMAMI_SCRIPT_URL: blankToUndefined(
    z.url('UMAMI_SCRIPT_URL must be the tracker script URL'),
  ),
  UMAMI_WEBSITE_ID: blankToUndefined(
    z.uuid('UMAMI_WEBSITE_ID must be the Umami website id'),
  ),

  // App-store review access: one designated account may sign in with this fixed
  // code, because a reviewer cannot receive an emailed one-time code. Both must be
  // set for the path to exist; see lib/review-access.ts. The code is a shared
  // secret typed into a Play Console form — keep it long and rotate it after a
  // review. A short value is rejected at boot rather than silently accepted.
  // `blankToUndefined` matters here: compose.server.yml passes `${VAR:-}`, so an
  // unconfigured deployment supplies an empty string rather than nothing. Without
  // it, `.email()` / `.min(12)` would reject "" and the API would refuse to boot.
  // Accepted `android:apk-key-hash:<base64url(sha256(cert))>` origins for passkeys,
  // comma-separated. One per signing certificate: the upload/release key, plus
  // Play's own key once enrolled in Play App Signing (Play re-signs, so the Play
  // build reports a different origin than the sideloaded one). Unset falls back to
  // the release key baked into lib/webauthn.ts. Read it through `androidAppOriginsSetting`.
  ANDROID_APP_ORIGINS: blankToUndefined(z.string()),
  // Deprecated singular name for ANDROID_APP_ORIGINS, still read for one release so a
  // server whose .env predates the rename keeps its passkeys. Remove it in the release after the one that renamed it.
  ANDROID_APP_ORIGIN: blankToUndefined(z.string()),

  // Initial administrators, comma-separated: an account created with one of these
  // verified addresses starts with the admin role (lib/admin-access.ts). Kept out of
  // the code so no address lives in the repo. Existing grants are stored in the
  // database and never re-applied at sign-in, so removing an address here does not
  // revoke anyone. Empty or unset means no new account becomes an administrator.
  ADMIN_EMAILS: blankToUndefined(
    z
      .string()
      .transform((value) =>
        value
          .split(',')
          .map((entry) => entry.trim().toLowerCase())
          .filter(Boolean),
      )
      .pipe(z.array(z.email('ADMIN_EMAILS must list email addresses'))),
  ),

  // Ownership proofs that AI assistant directories fetch from the canonical origin
  // (routes/directory-verification.ts). Each is public, set once from the directory's
  // own dashboard or key, and the route answers 404 while it is unset.
  // The official MCP Registry's HTTP proof: "v=MCPv1; k=ed25519; p=<public key>".
  MCP_REGISTRY_AUTH: blankToUndefined(z.string().startsWith('v=MCPv1;')),
  // ChatGPT plugin directory domain challenge token (plain text).
  OPENAI_APPS_CHALLENGE: blankToUndefined(z.string()),
  // Google Connected Apps domain challenge (JSON, served as given).
  GOOGLE_CONNECTED_APPS_CHALLENGE: blankToUndefined(z.string()),

  REVIEW_ACCOUNT_EMAIL: blankToUndefined(z.email()),
  REVIEW_ACCOUNT_CODE: blankToUndefined(
    z.string().min(12, 'REVIEW_ACCOUNT_CODE must be at least 12 characters'),
  ),
})

/**
 * Every variable this app reads. Exported so a test can assert the deployment
 * actually supplies them: compose.server.yml enumerates the container's
 * environment, so a key added here but not there is silently undefined in
 * production — which is how GOOGLE_WEB_CLIENT_ID came to work only by accident,
 * via a .env baked into the image. See env.test.ts.
 */
export const envKeys = Object.keys(envSchema.shape)

const parsed = envSchema.safeParse(process.env)
if (!parsed.success) {
  const issues = parsed.error.issues
    .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
    .join('\n')
  throw new Error(`Invalid environment configuration:\n${issues}`)
}

export const env = parsed.data

/**
 * A renamed setting's value: the new name wins, and the old one is read only when the new
 * one is unset (the one-release fallback for a variable deployed servers already set).
 *
 * @returns the value, and the old name when that is where it came from, so the caller can
 *   warn the operator to rename it.
 */
export function renamedSetting(
  current: string | undefined,
  previous: { name: string; value: string | undefined },
): { value: string | undefined; deprecatedName: string | null } {
  if (current !== undefined) return { value: current, deprecatedName: null }
  if (previous.value !== undefined)
    return { value: previous.value, deprecatedName: previous.name }
  return { value: undefined, deprecatedName: null }
}

/** ANDROID_APP_ORIGINS, falling back to its old name ANDROID_APP_ORIGIN for one release. */
export const androidAppOriginsSetting = renamedSetting(
  env.ANDROID_APP_ORIGINS,
  {
    name: 'ANDROID_APP_ORIGIN',
    value: env.ANDROID_APP_ORIGIN,
  },
)

/** Allowed browser origins, parsed from the comma-separated CLIENT_ORIGIN. */
export const clientOrigins = env.CLIENT_ORIGIN.split(',')
  .map((value) => value.trim())
  .filter(Boolean)

/**
 * The public address of the web app (the first CLIENT_ORIGIN, without a trailing slash), for
 * links in emails. Falls back to the local dev address when none is configured.
 */
export const publicAppUrl = (
  clientOrigins[0] ?? 'http://localhost:5173'
).replace(/\/$/, '')

export const isProduction = env.NODE_ENV === 'production'
/** Demo mode returns sign-in codes in the response; never enable in production. */
export const demoMode = env.DEMO_MODE && !isProduction
