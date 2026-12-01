import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import {
  PINNED_FOOTER_ATTRIBUTE,
  focusedTextField,
  revealFocusedField,
} from './focusedField.js'

interface Box {
  top: number
  bottom: number
}

/**
 * Build a scroll box holding a text field and a pinned footer, with fixed layout
 * boxes (jsdom does no layout). The field's box moves with `scrollTop`, as a real
 * scrolled child would; the box and footer stay put, as a sticky footer does.
 */
function setUp(
  context: TestContext,
  layout: { box: Box; field: Box; footer?: Box; viewportHeight?: number },
) {
  const dom = new JSDOM(
    `<div id="box"><textarea id="field"></textarea>` +
      `<div id="footer" ${PINNED_FOOTER_ATTRIBUTE}><input id="footer-input"></div></div>`,
  )
  const previous = new Map<string, PropertyDescriptor | undefined>()
  for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
  })) {
    previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { configurable: true, value })
  }
  context.after(() => {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  })

  const { document } = dom.window
  const box = document.getElementById('box') as HTMLElement
  const field = document.getElementById('field') as HTMLElement
  const footer = document.getElementById('footer') as HTMLElement
  if (!layout.footer) footer.removeAttribute(PINNED_FOOTER_ATTRIBUTE)

  const rect = (b: Box) =>
    ({ top: b.top, bottom: b.bottom, height: b.bottom - b.top }) as DOMRect
  box.getBoundingClientRect = () => rect(layout.box)
  footer.getBoundingClientRect = () =>
    rect(layout.footer ?? { top: 9999, bottom: 9999 })
  // The footer's own input sits inside the pinned footer and never scrolls.
  ;(
    document.getElementById('footer-input') as HTMLElement
  ).getBoundingClientRect = () =>
    rect(layout.footer ?? { top: 9999, bottom: 9999 })
  field.getBoundingClientRect = () =>
    rect({
      top: layout.field.top - box.scrollTop,
      bottom: layout.field.bottom - box.scrollTop,
    })
  Object.defineProperty(dom.window, 'visualViewport', {
    configurable: true,
    value: { offsetTop: 0, height: layout.viewportHeight ?? 2000 },
  })
  return { box, field, footer, document }
}

test('a field hidden behind the pinned footer scrolls up above it', (t) => {
  const { box, field } = setUp(t, {
    box: { top: 100, bottom: 800 },
    footer: { top: 700, bottom: 800 },
    field: { top: 650, bottom: 750 },
  })
  field.focus()

  revealFocusedField(box)

  // Field bottom 750 must end 8px above the footer top 700.
  assert.equal(box.scrollTop, 58)
})

test('the keyboard (visual viewport) bounds the band as well as the footer', (t) => {
  const { box, field } = setUp(t, {
    box: { top: 100, bottom: 800 },
    footer: { top: 700, bottom: 800 },
    field: { top: 500, bottom: 560 },
    viewportHeight: 520,
  })
  field.focus()

  revealFocusedField(box)

  assert.equal(box.scrollTop, 48)
})

test('a field already in view does not move', (t) => {
  const { box, field } = setUp(t, {
    box: { top: 100, bottom: 800 },
    footer: { top: 700, bottom: 800 },
    field: { top: 300, bottom: 360 },
  })
  field.focus()

  revealFocusedField(box)

  assert.equal(box.scrollTop, 0)
})

test("the footer's own field and unfocused boxes are left alone", (t) => {
  const { box, document } = setUp(t, {
    box: { top: 100, bottom: 800 },
    footer: { top: 700, bottom: 800 },
    field: { top: 650, bottom: 750 },
  })

  revealFocusedField(box)
  assert.equal(box.scrollTop, 0)
  ;(document.getElementById('footer-input') as HTMLElement).focus()
  revealFocusedField(box)
  assert.equal(box.scrollTop, 0)
})

test('only text-entry elements count as a focused text field', (t) => {
  const { document } = setUp(t, {
    box: { top: 0, bottom: 100 },
    field: { top: 0, bottom: 10 },
  })
  assert.equal(focusedTextField(), null)
  ;(document.getElementById('field') as HTMLElement).focus()
  assert.equal(focusedTextField()?.id, 'field')
})
