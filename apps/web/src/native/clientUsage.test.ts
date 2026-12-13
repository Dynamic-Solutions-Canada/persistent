import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classifyClient, collectClientUsage } from './clientUsage.js'
import { clientUsageSchema } from '@persistent/shared'

test('native bridges take precedence over WebView user agents and display mode', () => {
  assert.deepEqual(classifyClient('android', false, false, 'Linux'), {
    app: 'android',
    platform: 'android',
  })
  assert.deepEqual(classifyClient('ios', false, false, 'Macintosh'), {
    app: 'ios',
    platform: 'ios',
  })
  assert.deepEqual(classifyClient(null, true, true, 'Chrome Windows'), {
    app: 'windows',
    platform: 'windows',
  })
})

test('browser and PWA modes stay distinct and unsupported platforms stay unknown', () => {
  assert.deepEqual(classifyClient(null, false, true, 'Android Linux'), {
    app: 'pwa',
    platform: 'android',
  })
  assert.deepEqual(classifyClient(null, false, false, 'iPhone Mac OS X'), {
    app: 'browser',
    platform: 'ios',
  })
  assert.deepEqual(classifyClient(null, false, false, 'Macintosh'), {
    app: 'browser',
    platform: 'macos',
  })
  assert.deepEqual(classifyClient(null, false, false, 'Unrecognized'), {
    app: 'browser',
    platform: 'unknown',
  })
})

test('client identity bounds versions and rejects role/owner injection', () => {
  const input = {
    app: 'browser',
    platform: 'windows',
    webVersion: '1.0.0',
    nativeVersion: null,
  }
  assert.equal(clientUsageSchema.safeParse(input).success, true)
  assert.equal(
    clientUsageSchema.safeParse({ ...input, userId: 'someone-else' }).success,
    false,
  )
  assert.equal(
    clientUsageSchema.safeParse({ ...input, isAdmin: true }).success,
    false,
  )
  assert.equal(
    clientUsageSchema.safeParse({ ...input, webVersion: 'x'.repeat(65) })
      .success,
    false,
  )
  assert.equal(
    clientUsageSchema.safeParse({ ...input, app: 'made-up' }).success,
    false,
  )
})

test('a delayed native version cannot report after its account was replaced', async () => {
  const controller = new AbortController()
  let resolve!: (info: { version: string }) => void
  const info = new Promise<{ version: string }>((done) => {
    resolve = done
  })
  const pending = collectClientUsage(
    { app: 'android', platform: 'android' },
    '1.0.0',
    () => info,
    controller.signal,
  )
  controller.abort()
  resolve({ version: '2.0.0' })
  await assert.rejects(pending, { name: 'AbortError' })
})

test('non-native sessions never invoke the native version bridge', async () => {
  const usage = await collectClientUsage(
    { app: 'pwa', platform: 'windows' },
    '1.0.0',
    async () => {
      throw new Error('Native lookup must not run')
    },
  )
  assert.deepEqual(usage, {
    app: 'pwa',
    platform: 'windows',
    webVersion: '1.0.0',
    nativeVersion: null,
  })
})

test('Linux native host identity is distinct from a Linux browser and validates against the shared contract', () => {
  const identity = classifyClient(null, true, false, 'Linux', 'linux')
  assert.deepEqual(identity, { app: 'linux', platform: 'linux' })
  assert.equal(
    clientUsageSchema.safeParse({
      ...identity,
      webVersion: '1.0.0',
      nativeVersion: null,
    }).success,
    true,
  )
})

test('macOS native host identity validates against the shared contract', () => {
  const identity = classifyClient(null, true, false, 'Macintosh', 'macos')
  assert.deepEqual(identity, { app: 'macos', platform: 'macos' })
  assert.equal(
    clientUsageSchema.safeParse({
      ...identity,
      webVersion: '1.0.0',
      nativeVersion: null,
    }).success,
    true,
  )
})
