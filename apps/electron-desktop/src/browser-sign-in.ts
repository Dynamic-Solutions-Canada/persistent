/**
 * Signing in through the system browser (docs/auth-architecture.md, "Desktop apps: signing in
 * through the browser"). One attempt listens on this computer only, gives the URL to open, and
 * waits for the browser to come back with a one-time code. The code is useless without
 * `verifier`, which never leaves the app until the hosted page redeems both.
 * `BrowserSignInFlow` runs the attempts for the page.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

const CALLBACK_PATH = '/signed-in'

/** How long the user has to finish in the browser. */
const TIMEOUT_MS = 10 * 60_000

export interface BrowserSignInAttempt {
  /** The page to open in the system browser. */
  readonly url: string
  /** The secret that redeems the code. */
  readonly verifier: string
  /** The code the browser brought back, or null when the attempt timed out or was cancelled. */
  readonly code: Promise<string | null>
  cancel(): void
}

/** A random token in base64url, 32 bytes. */
function newToken(): string {
  return randomBytes(32).toString('base64url')
}

/** The code in a callback carrying this attempt's state, or null for anything else. */
function codeFrom(
  method: string | undefined,
  target: string | undefined,
  state: string,
): string | null {
  if (method !== 'GET' || !target?.startsWith(`${CALLBACK_PATH}?`)) return null
  const query = new URLSearchParams(target.slice(CALLBACK_PATH.length + 1))
  const received = Buffer.from(query.get('state') ?? '')
  const expected = Buffer.from(state)
  if (received.length !== expected.length) return null
  if (!timingSafeEqual(received, expected)) return null

  const code = query.get('code')
  return code && /^[A-Za-z0-9_-]{43}$/.test(code) ? code : null
}

/**
 * Start listening. Rejects when no local port can be opened.
 *
 * @param server The configured server origin.
 * @param timeoutMs How long to wait for the browser.
 */
export async function beginBrowserSignIn(
  server: string,
  timeoutMs = TIMEOUT_MS,
): Promise<BrowserSignInAttempt> {
  const state = newToken()
  const verifier = newToken()
  let finish!: (code: string | null) => void
  const code = new Promise<string | null>((resolve) => (finish = resolve))

  const listener: Server = createServer((request, response) => {
    const received = codeFrom(request.method, request.url, state)
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Connection', 'close')
    if (!received) {
      response.writeHead(404).end()
      return
    }
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.writeHead(302, {
      Location: `${server}/desktop-sign-in?result=done`,
    })
    // After the reply, so the browser is not left on a dead page; `close` also comes when
    // the browser went away first, and the code it brought still counts.
    response.once('close', () => settle(received))
    response.end()
  })

  const timer = setTimeout(() => settle(null), timeoutMs)
  timer.unref()

  function settle(value: string | null): void {
    clearTimeout(timer)
    listener.close()
    finish(value)
  }

  try {
    await new Promise<void>((resolve, reject) => {
      listener.once('error', reject)
      listener.listen(0, '127.0.0.1', resolve)
    })
  } catch (error) {
    settle(null)
    throw error
  }

  const url = new URL('/desktop-sign-in', server)
  url.searchParams.set('port', String((listener.address() as AddressInfo).port))
  url.searchParams.set('state', state)
  url.searchParams.set(
    'challenge',
    createHash('sha256').update(verifier).digest('base64url'),
  )
  return { url: url.href, verifier, code, cancel: () => settle(null) }
}

/** What the flow needs from the app around it. */
export interface BrowserSignInHost {
  server(): string
  openBrowser(url: string): Promise<void>
  showApp(): void
  tellPage(message: { type: string; code?: string; verifier?: string }): void
  log(message: string, error?: unknown): void
}

/** Runs at most one attempt at a time and reports its result to the page. */
export class BrowserSignInFlow {
  private current: Promise<BrowserSignInAttempt> | null = null

  constructor(private host: BrowserSignInHost) {}

  /**
   * Open the browser to sign in, wait for it, and give the result to the page, which redeems it
   * for this app's own session. While an attempt is waiting, this opens the same one again, so
   * a tab that is already open keeps working.
   */
  async start(): Promise<void> {
    const waiting = this.current
    const attempting = waiting ?? beginBrowserSignIn(this.host.server())
    this.current = attempting

    let attempt: BrowserSignInAttempt
    try {
      attempt = await attempting
      if (this.current !== attempting) return
      await this.host.openBrowser(attempt.url)
    } catch (error) {
      if (this.current !== attempting) return
      this.host.log('Browser could not open for sign-in', error)
      this.cancel()
      this.host.tellPage({ type: 'browserSignInFailed' })
      return
    }
    // The call that began the attempt is the one waiting for its result.
    if (waiting) return

    const code = await attempt.code
    // Cancelled: the page moved on (signed in another way, or reloaded).
    if (this.current !== attempting) return
    this.current = null
    if (!code) {
      this.host.tellPage({ type: 'browserSignInFailed' })
      return
    }
    this.host.showApp()
    this.host.tellPage({
      type: 'browserSignIn',
      code,
      verifier: attempt.verifier,
    })
  }

  /** Stop waiting for the browser, without telling the page. */
  cancel(): void {
    const attempting = this.current
    this.current = null
    // A listener that never opened has nothing to cancel; `start` reported it.
    attempting?.then(
      (attempt) => attempt.cancel(),
      () => {},
    )
  }
}
