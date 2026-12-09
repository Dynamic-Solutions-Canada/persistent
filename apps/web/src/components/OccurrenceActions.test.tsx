/**
 * Completion must require a separate confirmation and cancellation never writes,
 * unless the person turned the confirmation off, where one tap completes one firing.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import type { Occurrence } from '@persistent/shared'

const require = createRequire(import.meta.url)
const { OccurrenceActions } =
  require('./OccurrenceActions.tsx') as typeof import('./OccurrenceActions.js')

/**
 * A button's text without the <style> tags Emotion injects beside an icon the
 * first time it renders, which jsdom counts as textContent.
 */
function visibleText(el: Element): string {
  const copy = el.cloneNode(true) as Element
  copy.querySelectorAll('style').forEach((style) => style.remove())
  return copy.textContent.trim()
}

test('Done only arms confirmation, Not yet cancels, and Confirm done completes', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' })
  const previous = new Map<string, PropertyDescriptor | undefined>()
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  }
  const occurrence: Occurrence = {
    id: 'test-firing',
    reminderId: 'test-reminder',
    status: 'FIRED',
    scheduledFor: '2026-10-10T12:00:00Z',
    firedAt: '2026-10-10T12:00:00Z',
    lastNotifiedAt: '2026-10-10T12:00:00Z',
    acknowledgedAt: null,
    snoozedUntil: null,
    escalatedAt: null,
    supersededAt: null,
    checkedItemIds: [],
    acknowledgedByAgent: null,
    reminder: {
      title: 'Test reminder',
      details: null,
      type: 'NONE',
      typeData: {},
      persistence: 'PERSISTENT',
      soundIntervalSeconds: null,
      shadeProminence: 'INHERIT',
      hideCheckedItems: false,
    },
  }
  let completions = 0
  const root = createRoot(dom.window.document.getElementById('root')!)
  const button = (label: string) =>
    [...dom.window.document.querySelectorAll('button')].find(
      (el) => visibleText(el) === label,
    )!

  try {
    await act(async () =>
      root.render(
        <OccurrenceActions
          occurrence={occurrence}
          onDone={() => {
            completions += 1
          }}
          doneLoading={false}
          onSnooze={() => {}}
          onSilence={() => {}}
          silenceLoading={false}
        />,
      ),
    )
    await act(async () => button('Done').click())
    assert.equal(completions, 0)
    assert.ok(button('Confirm done'))
    await act(async () => button('Not yet').click())
    assert.equal(completions, 0)
    assert.ok(button('Done'))
    await act(async () => button('Done').click())
    await act(async () => button('Confirm done').click())
    assert.equal(completions, 1)
  } finally {
    await act(async () => root.unmount())
    dom.window.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('with confirmation off, Done completes on one tap and a double tap completes once', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' })
  const previous = new Map<string, PropertyDescriptor | undefined>()
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  }
  let completions = 0
  const root = createRoot(dom.window.document.getElementById('root')!)
  const done = () =>
    [...dom.window.document.querySelectorAll('button')].find(
      (el) => visibleText(el) === 'Done',
    )!

  try {
    await act(async () =>
      root.render(
        <OccurrenceActions
          occurrence={{ status: 'FIRED', reminder: { title: 'Test reminder' } }}
          confirm={false}
          onDone={() => {
            completions += 1
          }}
          doneLoading={false}
          onSnooze={() => {}}
          onSilence={() => {}}
          silenceLoading={false}
        />,
      ),
    )
    await act(async () => done().click())
    assert.equal(completions, 1)
    // The second tap of a double tap, which would land on the next firing's Done.
    await act(async () => done().click())
    assert.equal(completions, 1)
  } finally {
    await act(async () => root.unmount())
    dom.window.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
