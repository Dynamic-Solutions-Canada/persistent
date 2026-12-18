/**
 * `parseHostSettings` is what stands between a native process and the Settings
 * screen, and that process may be an older build than this bundle. Two rules to
 * hold onto: existing settings require a complete payload, while a setting
 * introduced later may be absent on an older host. Values merely off one of the
 * offered lists are snapped so the picker never renders blank.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  desktopPlatform,
  isElectronHost,
  notifyHostSignedIn,
  parseHostSettings,
  reportForegroundPaints,
} from './desktopBridge.js'

const complete = {
  notifications: true,
  snoozeMinutes: 15,
  snoozeChoices: [
    { minutes: 5, label: '5 min' },
    { minutes: 15, label: '15 min' },
    { minutes: 60, label: '1 hr' },
  ],
  pinFlyout: false,
  startAtSignIn: true,
  flyoutSize: 'standard',
  flyoutPlacement: 'tray',
  flyoutSizes: [
    { id: 'compact', label: 'Compact', width: 380, height: 560 },
    { id: 'standard', label: 'Standard', width: 420, height: 680 },
  ],
}

test('parseHostSettings: accepts a complete payload', () => {
  assert.deepEqual(parseHostSettings(complete), complete)
})

test('parseHostSettings: ignores fields a newer host adds', () => {
  assert.deepEqual(
    parseHostSettings({ ...complete, somethingNew: 'ignored' }),
    complete,
  )
})

test('parseHostSettings: rejects a payload missing any field', () => {
  for (const field of Object.keys(complete).filter(
    (field) => field !== 'flyoutPlacement',
  )) {
    const partial: Record<string, unknown> = { ...complete }
    delete partial[field]
    assert.equal(
      parseHostSettings(partial),
      null,
      `expected null without ${field}`,
    )
  }
})

test('parseHostSettings: keeps older hosts without placement controls usable', () => {
  const { flyoutPlacement: _placement, ...olderHost } = complete
  assert.deepEqual(parseHostSettings(olderHost), olderHost)
})

test('parseHostSettings: rejects a field of the wrong type', () => {
  assert.equal(parseHostSettings({ ...complete, snoozeMinutes: '15' }), null)
  assert.equal(parseHostSettings({ ...complete, notifications: 1 }), null)
  assert.equal(parseHostSettings({ ...complete, pinFlyout: 'true' }), null)
  assert.equal(parseHostSettings({ ...complete, startAtSignIn: null }), null)
  assert.equal(parseHostSettings({ ...complete, flyoutSize: 42 }), null)
  assert.equal(
    parseHostSettings({ ...complete, flyoutPlacement: 'elsewhere' }),
    null,
  )
})

test('parseHostSettings: rejects a payload with no usable options, since a picker would be empty', () => {
  assert.equal(parseHostSettings({ ...complete, flyoutSizes: [] }), null)
  assert.equal(
    parseHostSettings({ ...complete, flyoutSizes: 'standard' }),
    null,
  )
  assert.equal(
    parseHostSettings({ ...complete, flyoutSizes: [{ id: 'standard' }] }),
    null,
  )
  assert.equal(parseHostSettings({ ...complete, snoozeChoices: [] }), null)
  assert.equal(
    parseHostSettings({ ...complete, snoozeChoices: [{ minutes: 5 }] }),
    null,
  )
})

test('parseHostSettings: drops a malformed option but keeps the rest', () => {
  const mixed = {
    ...complete,
    flyoutSizes: [...complete.flyoutSizes, { id: 'tall' }],
  }
  assert.deepEqual(parseHostSettings(mixed)?.flyoutSizes, complete.flyoutSizes)
})

test('parseHostSettings: drops a duplicate option, which would collide as a React key', () => {
  const dupes = {
    ...complete,
    flyoutSizes: [
      ...complete.flyoutSizes,
      { id: 'standard', label: 'Standard again', width: 1, height: 2 },
    ],
    snoozeChoices: [
      ...complete.snoozeChoices,
      { minutes: 15, label: '15 min again' },
    ],
  }
  const parsed = parseHostSettings(dupes)
  assert.deepEqual(parsed?.flyoutSizes, complete.flyoutSizes)
  assert.deepEqual(parsed?.snoozeChoices, complete.snoozeChoices)
})

test('parseHostSettings: snaps a snooze the host cannot offer to the nearest it can', () => {
  // 10 sits between the offered 5 and 15. The Windows toast resolves it the same
  // way (ToastNotifier.NearestOffered), and both keep the first on a tie.
  assert.equal(
    parseHostSettings({ ...complete, snoozeMinutes: 10 })?.snoozeMinutes,
    5,
  )
  assert.equal(
    parseHostSettings({ ...complete, snoozeMinutes: 180 })?.snoozeMinutes,
    60,
  )
  assert.equal(
    parseHostSettings({ ...complete, snoozeMinutes: 0 })?.snoozeMinutes,
    5,
  )
})

test('parseHostSettings: falls back to the first size when the current one is not on offer', () => {
  assert.equal(
    parseHostSettings({ ...complete, flyoutSize: 'enormous' })?.flyoutSize,
    'compact',
  )
})

test('parseHostSettings: rejects anything that is not an object', () => {
  assert.equal(parseHostSettings(null), null)
  assert.equal(parseHostSettings(undefined), null)
  assert.equal(parseHostSettings('hostSettings'), null)
  assert.equal(parseHostSettings([complete]), null)
})

test('Linux host settings retain optional capabilities and reject false platform data', () => {
  const linux = { ...complete, platform: 'linux', snoozeInApp: true }
  assert.deepEqual(parseHostSettings(linux), linux)
  assert.equal(parseHostSettings({ ...linux, platform: 'android' }), null)
  assert.equal(parseHostSettings({ ...linux, snoozeInApp: 'true' }), null)
})

test('macOS host settings are accepted like Linux', () => {
  const macos = { ...complete, platform: 'macos', snoozeInApp: true }
  assert.deepEqual(parseHostSettings(macos), macos)
})

// Linux and macOS share the Electron preload; WebView2 builds never send a platform.
test('desktop platform identifies Windows, Linux and macOS hosts', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const postMessage = () => {}
  const cases = [
    { host: { chrome: { webview: { postMessage } } }, platform: 'windows' },
    {
      host: { persistentDesktop: { platform: 'linux', postMessage } },
      platform: 'linux',
    },
    {
      host: { persistentDesktop: { platform: 'macos', postMessage } },
      platform: 'macos',
    },
    { host: {}, platform: null },
  ] as const
  try {
    for (const { host, platform } of cases) {
      Object.defineProperty(globalThis, 'window', {
        value: host,
        configurable: true,
      })
      assert.equal(desktopPlatform(), platform)
      assert.equal(
        isElectronHost(),
        platform === 'linux' || platform === 'macos',
      )
    }
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('host navigation rejects backslash and whitespace open-redirect forms', async () => {
  const { onHostMessage } = await import('./desktopBridge.js')
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  let receive!: (event: { data: unknown }) => void
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      chrome: {
        webview: {
          postMessage: () => {},
          addEventListener: (_type: string, handler: typeof receive) => {
            receive = handler
          },
          removeEventListener: () => {},
        },
      },
    },
  })
  try {
    const paths: string[] = []
    const unsubscribe = onHostMessage((message) => {
      if (message.type === 'navigate') paths.push(message.path)
    })
    for (const path of [
      '//evil.example',
      '/\\evil.example',
      '/\n/evil.example',
      '/',
      '/settings',
    ])
      receive({ data: { type: 'navigate', path } })
    assert.deepEqual(paths, ['/', '/settings'])
    unsubscribe()
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('device clock is optional and accepts only native 12h/24h values', () => {
  for (const deviceTimeFormat of ['12h', '24h']) {
    assert.equal(
      parseHostSettings({ ...complete, deviceTimeFormat })?.deviceTimeFormat,
      deviceTimeFormat,
    )
  }
  for (const deviceTimeFormat of [null, true, 12, '13h', {}, undefined]) {
    assert.deepEqual(
      parseHostSettings({ ...complete, deviceTimeFormat }),
      complete,
    )
  }
})

test('browser sign-in is optional and must be a real answer', () => {
  for (const browserSignIn of [true, false])
    assert.equal(
      parseHostSettings({ ...complete, browserSignIn })?.browserSignIn,
      browserSignIn,
    )
  assert.equal(parseHostSettings(complete)?.browserSignIn, undefined)
  assert.equal(parseHostSettings({ ...complete, browserSignIn: 'yes' }), null)
})

// Every desktop host must receive session confirmation before entering flyout mode.
test('online session confirmation reaches every desktop host', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  try {
    for (const platform of ['windows', 'linux', 'macos']) {
      const messages: unknown[] = []
      const postMessage = (message: unknown) => messages.push(message)
      const host =
        platform === 'windows'
          ? { chrome: { webview: { postMessage } } }
          : { persistentDesktop: { platform, postMessage } }
      Object.defineProperty(globalThis, 'window', {
        value: host,
        configurable: true,
      })
      notifyHostSignedIn()
      assert.deepEqual(messages, [{ type: 'signedIn' }], platform)
    }
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

// The Windows flyout stays invisible on open until this arrives, so it must follow a
// presented frame (two animation frames) and only ever a return to visible.
test('foreground paints are reported two frames after the page becomes visible', () => {
  const saved = [
    'window',
    'document',
    'requestAnimationFrame',
    'cancelAnimationFrame',
  ].map(
    (name) =>
      [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  )
  const define = (name: string, value: unknown) =>
    Object.defineProperty(globalThis, name, { value, configurable: true })
  try {
    const messages: unknown[] = []
    define('window', {
      chrome: { webview: { postMessage: (m: unknown) => messages.push(m) } },
    })
    const listeners: (() => void)[] = []
    const doc = {
      visibilityState: 'hidden',
      addEventListener: (_: string, listener: () => void) =>
        listeners.push(listener),
      removeEventListener: () => {},
    }
    define('document', doc)
    let frames: (() => void)[] = []
    define('requestAnimationFrame', (callback: () => void) =>
      frames.push(callback),
    )
    define('cancelAnimationFrame', () => {})
    const runFrame = () => {
      const due = frames
      frames = []
      for (const callback of due) callback()
    }

    const stop = reportForegroundPaints()
    listeners.forEach((listener) => listener())
    runFrame()
    assert.deepEqual(messages, [], 'hiding reports nothing')

    doc.visibilityState = 'visible'
    listeners.forEach((listener) => listener())
    runFrame()
    assert.deepEqual(messages, [], 'not before the frame is presented')
    runFrame()
    assert.deepEqual(messages, [{ type: 'foregroundPainted' }])
    stop()
  } finally {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
})
