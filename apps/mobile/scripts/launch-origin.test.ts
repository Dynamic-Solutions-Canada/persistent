/** The bundled address and the native per-install rule must name the same public origin. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

test('server.url is the origin LaunchOrigin treats as the public address', async () => {
  // A dev override would replace the production address; this checks the shipping value.
  delete process.env.PERSISTENT_ANDROID_DEV_URL
  delete process.env.PERSISTENT_IOS_DEV_URL
  const { default: config } = await import('../capacitor.config.ts')

  const kotlin = readFileSync(
    new URL('../android-plugin/LaunchOrigin.kt', import.meta.url),
    'utf8',
  )
  const publicOrigin = /const val PUBLIC_ORIGIN = "([^"]+)"/.exec(kotlin)?.[1]

  // If these drift, LaunchOrigin.choose never recognises a production build and every
  // install still signed in on the original address is signed out by the update.
  assert.ok(publicOrigin, 'LaunchOrigin.kt must declare PUBLIC_ORIGIN')
  assert.equal(config.server?.url, publicOrigin)
})
