/**
 * Sign-in inside a desktop app: a host that can use the system browser offers that and the
 * emailed code only, and its answer is redeemed by the page; an older host keeps every
 * in-app method.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createRequire } from 'node:module'
import { JSDOM } from 'jsdom'
import type { SessionUser } from '@persistent/shared'

// Joy UI's default exports resolve only through `require` under Node.
const require = createRequire(import.meta.url)

const code = 'c'.repeat(43)
const verifier = 'v'.repeat(43)

const user: SessionUser = {
  id: 'user-1',
  email: 'person@example.test',
  displayName: null,
  timeZone: 'UTC',
  createdAt: '2026-01-01T00:00:00.000Z',
}

/** Render the signed-out screen in a Windows host with or without the capability. */
async function inWindowsHost(
  browserSignIn: boolean | undefined,
  run: (page: {
    text: () => string
    click: (label: string) => Promise<void>
    fromHost: (message: unknown) => Promise<void>
    posted: { type: string }[]
    requests: { path: string; body: unknown }[]
  }) => Promise<void>,
): Promise<void> {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'https://persistent.example/',
    pretendToBeVisual: true,
  })
  const posted: { type: string }[] = []
  const requests: { path: string; body: unknown }[] = []
  const listeners = new Set<(event: { data: unknown }) => void>()
  const send = (data: unknown) =>
    listeners.forEach((listener) => listener({ data }))
  const settings = {
    platform: 'windows',
    ...(browserSignIn === undefined ? {} : { browserSignIn }),
    notifications: false,
    snoozeMinutes: 15,
    snoozeChoices: [{ minutes: 15, label: '15 min' }],
    pinFlyout: false,
    startAtSignIn: false,
    flyoutSize: 'tall',
    flyoutSizes: [{ id: 'tall', label: 'Tall', width: 420, height: 960 }],
  }
  Object.defineProperty(dom.window, 'chrome', {
    value: {
      webview: {
        postMessage: (message: { type: string }) => {
          posted.push(message)
          if (message.type === 'getHostSettings')
            send({ type: 'hostSettings', settings })
        },
        addEventListener: (
          _: string,
          listener: (e: { data: unknown }) => void,
        ) => listeners.add(listener),
        removeEventListener: (
          _: string,
          listener: (e: { data: unknown }) => void,
        ) => listeners.delete(listener),
      },
    },
  })
  dom.window.matchMedia = ((media: string) => ({
    matches: false,
    media,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  })) as unknown as typeof dom.window.matchMedia

  const values: Record<string, unknown> = {
    React,
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    localStorage: dom.window.localStorage,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    DocumentFragment: dom.window.DocumentFragment,
    IS_REACT_ACT_ENVIRONMENT: true,
    // Any socket or provider script belongs to other tests.
    WebSocket: class {
      close() {}
      addEventListener() {}
    },
    fetch: async (input: string | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'https://persistent.example').pathname
      requests.push({
        path,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      })
      const body =
        path === '/api/auth/config'
          ? { googleClientId: null, apple: null, moveTo: null }
          : path === '/api/auth/desktop/complete'
            ? { user }
            : { user: null }
      return new Response(JSON.stringify(body), {
        headers: { 'content-type': 'application/json' },
      })
    },
  }
  const previous = new Map<string, PropertyDescriptor | undefined>()
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    })
  }

  const { QueryClient, QueryClientProvider } =
    require('@tanstack/react-query') as typeof import('@tanstack/react-query')
  const { AuthProvider } =
    require('../auth/useAuth.tsx') as typeof import('../auth/useAuth.js')
  const { SettingsProvider } =
    require('../settings/useSettings.tsx') as typeof import('../settings/useSettings.js')
  const { SignInPage } =
    require('./SignInPage.tsx') as typeof import('./SignInPage.js')
  const client = new QueryClient()
  const container = dom.window.document.getElementById('root')!
  const root = createRoot(container)
  const settle = () => act(() => new Promise((r) => setTimeout(r, 20)))
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <SettingsProvider>
            <AuthProvider>
              <SignInPage />
            </AuthProvider>
          </SettingsProvider>
        </QueryClientProvider>,
      ),
    )
    await settle()
    await run({
      text: () => container.textContent ?? '',
      click: async (label) => {
        const button = [...container.querySelectorAll('button')].find(
          (entry) => entry.textContent === label,
        )
        assert.ok(button, `${label}: ${container.textContent}`)
        await act(async () => button.click())
      },
      fromHost: async (message) => {
        await act(async () => send(message))
        await settle()
      },
      posted,
      requests,
    })
  } finally {
    await act(async () => root.unmount())
    client.clear()
    dom.window.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
}

test('a capable host signs in through the browser, with the emailed code beside it', async () => {
  await inWindowsHost(true, async (page) => {
    assert.match(page.text(), /Sign in with your browser/)
    assert.match(page.text(), /Use email instead/)
    assert.doesNotMatch(page.text(), /passkey/)

    await page.click('Sign in with your browser')
    assert.ok(page.posted.some((m) => m.type === 'startBrowserSignIn'))
    assert.match(page.text(), /Open the browser again/)

    await page.fromHost({ type: 'browserSignInFailed' })
    assert.match(page.text(), /Couldn't sign in with your browser/)

    await page.click('Sign in with your browser')
    await page.fromHost({ type: 'browserSignIn', code: 'bad', verifier })
    assert.ok(!page.requests.some((r) => r.path.endsWith('/complete')))
    await page.fromHost({ type: 'browserSignIn', code, verifier })
    assert.deepEqual(
      page.requests.find((r) => r.path === '/api/auth/desktop/complete')?.body,
      { code, verifier },
    )
    assert.ok(page.posted.some((m) => m.type === 'signedIn'))
  })
})

test('an older host keeps the in-app methods', async () => {
  await inWindowsHost(undefined, async (page) => {
    assert.doesNotMatch(page.text(), /with your browser/)
    assert.match(page.text(), /Use email instead/)
  })
})
