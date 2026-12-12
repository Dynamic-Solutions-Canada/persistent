/**
 * A notification click that wakes the app just after a web deploy: the reminder opens, then the
 * page reloads itself onto the new build. The reminder must be open on the new page too.
 *
 * Runs the real route, dialogs and update check, and stands in for the browser's reload by
 * mounting the app again at whatever URL the check left behind.
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { animationFrameGlobals } from '../testing/animationFrame.js'

const require = createRequire(import.meta.url)
// Keep router, query and module state on the same export as the required components.
const { BrowserRouter, Route, Routes } =
  require('react-router-dom') as typeof import('react-router-dom')
const { QueryClientProvider } =
  require('@tanstack/react-query') as typeof import('@tanstack/react-query')
const { AuthProvider } =
  require('../auth/useAuth.tsx') as typeof import('../auth/useAuth.js')
const { SettingsProvider } =
  require('../settings/useSettings.tsx') as typeof import('../settings/useSettings.js')
const { queryClient } =
  require('../lib/queryClient.ts') as typeof import('../lib/queryClient.js')
const { createWebUpdateChecker } =
  require('../lib/webUpdate.ts') as typeof import('../lib/webUpdate.js')
const { reloadKeepingLinkedReminder } =
  require('../lib/linkedReminder.ts') as typeof import('../lib/linkedReminder.js')
const { ReminderDialogLink } =
  require('./ReminderDialogLink.tsx') as typeof import('./ReminderDialogLink.js')
const { ReminderDialogProvider } =
  require('./ReminderDialogs.tsx') as typeof import('./ReminderDialogs.js')

/** Let queries, the dialog's history steps and its exit animation settle. */
const settle = (ms = 30) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })

/** Open `path` in the app and return controls for it. Globals are restored after the test. */
async function open(context: TestContext, path: string) {
  const dom = new JSDOM('<div id="root"></div>', {
    url: `http://localhost${path}`,
  })
  const previous = new Map<string, PropertyDescriptor | undefined>()
  for (const [name, value] of Object.entries({
    React,
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    localStorage: dom.window.localStorage,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    DocumentFragment: dom.window.DocumentFragment,
    // Every list comes back empty: the dialog opens whether or not its reminder has loaded.
    fetch: async () => Response.json({ reminders: [], recipients: [] }),
    ...animationFrameGlobals(),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { configurable: true, value })
  }
  dom.window.scrollTo = () => {}

  const { document } = dom.window
  const mount = async () => {
    const root = createRoot(document.getElementById('root')!)
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <SettingsProvider>
            <BrowserRouter>
              <AuthProvider>
                <ReminderDialogProvider>
                  <Routes>
                    <Route path="/" element={<div>Current</div>} />
                    <Route
                      path="/reminders/:id"
                      element={<ReminderDialogLink kind="view" />}
                    />
                  </Routes>
                </ReminderDialogProvider>
              </AuthProvider>
            </BrowserRouter>
          </SettingsProvider>
        </QueryClientProvider>,
      ),
    )
    await settle()
    return root
  }

  let root = await mount()
  context.after(async () => {
    await act(async () => root.unmount())
    queryClient.clear()
    dom.window.close()
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  })

  return {
    dialogOpen: () => document.querySelector('[role="dialog"]') !== null,
    path: () => dom.window.location.pathname,
    closeDialog: async () => {
      const close = [...document.querySelectorAll('button')].find(
        (button) => button.textContent === 'Close',
      )
      assert.ok(close)
      await act(async () => close.click())
      // The dialog stays mounted for its 180 ms exit animation.
      await settle(250)
    },
    /** A new build is found, and the page reloads onto it. */
    updateToNewBuild: async () => {
      let reloads = 0
      await createWebUpdateChecker({
        localBuildId: () => 'current',
        servedBuildId: async () => 'new',
        storage: () => dom.window.sessionStorage,
        reload: () =>
          reloadKeepingLinkedReminder(() => {
            reloads += 1
          }),
      })()
      assert.equal(reloads, 1)
      await act(async () => root.unmount())
      root = await mount()
    },
  }
}

test('a reminder opened by a notification is still open after the page updates itself', async (context) => {
  const app = await open(context, '/reminders/first%20one')
  assert.equal(app.dialogOpen(), true)
  assert.equal(app.path(), '/')

  await app.updateToNewBuild()

  assert.equal(app.dialogOpen(), true)
  // Closing or Back must still leave the list, not the link.
  assert.equal(app.path(), '/')
})

test('a reminder the user has closed stays closed when the page updates itself', async (context) => {
  const app = await open(context, '/reminders/first')
  await app.closeDialog()
  assert.equal(app.dialogOpen(), false)

  await app.updateToNewBuild()

  assert.equal(app.dialogOpen(), false)
  assert.equal(app.path(), '/')
})
