/**
 * The Android vibration switch: hidden when the host has no such setting (an older
 * app always vibrates), saved through the host, and put back when a save fails.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'

const require = createRequire(import.meta.url)

type Bridge = {
  getReminderVibration: () => Promise<{ enabled: boolean }>
  setReminderVibration: (options: { enabled: boolean }) => Promise<void>
}

/** Render the card against [bridge] and run [body] with its container. */
async function withCard(
  bridge: Bridge,
  body: (container: HTMLElement) => Promise<void>,
) {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'https://persistent.example/settings/device',
    pretendToBeVisual: true,
  })
  const values = {
    React,
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    DocumentFragment: dom.window.DocumentFragment,
    IS_REACT_ACT_ENVIRONMENT: true,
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

  try {
    const { AndroidVibrationCard } =
      require('./AndroidVibrationCard.tsx') as typeof import('./AndroidVibrationCard.js')
    const container = dom.window.document.getElementById('root')!
    const root = createRoot(container)
    await act(async () => root.render(<AndroidVibrationCard bridge={bridge} />))
    await body(container)
    await act(async () => root.unmount())
  } finally {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
    dom.window.close()
  }
}

/** The card's switch, or null while the card is hidden. */
function switchIn(container: HTMLElement): HTMLInputElement | null {
  return container.querySelector('input[type="checkbox"]')
}

test('an app version without the setting shows no switch', async () => {
  const bridge: Bridge = {
    getReminderVibration: () =>
      Promise.reject(
        Object.assign(new Error('not implemented'), { code: 'UNIMPLEMENTED' }),
      ),
    setReminderVibration: () => Promise.resolve(),
  }
  await withCard(bridge, async (container) => {
    assert.equal(container.textContent, '')
  })
})

test('turning the switch off is saved in the host', async () => {
  const saved: boolean[] = []
  const bridge: Bridge = {
    getReminderVibration: () => Promise.resolve({ enabled: true }),
    setReminderVibration: async ({ enabled }) => {
      saved.push(enabled)
    },
  }
  await withCard(bridge, async (container) => {
    assert.equal(switchIn(container)?.checked, true)
    await act(async () => switchIn(container)!.click())
    assert.deepEqual(saved, [false])
    assert.equal(switchIn(container)?.checked, false)
  })
})

test('a refused save puts the switch back', async () => {
  const bridge: Bridge = {
    getReminderVibration: () => Promise.resolve({ enabled: true }),
    setReminderVibration: () => Promise.reject(new Error('refused')),
  }
  await withCard(bridge, async (container) => {
    await act(async () => switchIn(container)!.click())
    assert.equal(switchIn(container)?.checked, true)
  })
})
