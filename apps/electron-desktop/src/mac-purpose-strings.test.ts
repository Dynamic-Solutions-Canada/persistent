/** The Mac package must not ship Electron's vague permission wording, which App Review can question. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const manifest = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { build: { mac: { extendInfo: Record<string, unknown> } } }

test('the Mac package replaces every Electron purpose string', () => {
  for (const key of [
    'NSMicrophoneUsageDescription',
    'NSAudioCaptureUsageDescription',
    'NSCameraUsageDescription',
    'NSBluetoothAlwaysUsageDescription',
    'NSBluetoothPeripheralUsageDescription',
  ])
    assert.match(String(manifest.build.mac.extendInfo[key]), /^Persistent /)
})
