import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { appleListingProblems, checkAppleListing } from './apple-listing.ts'

const valid = {
  title: 'Persistent',
  subtitle: 'Reminders',
  promotionalText: 'Promotion',
  fullDescription: 'In sync with Persistent on the web.',
  keywords: 'reminders,nag',
}

test('a listing within the limits that names no other platform passes', () => {
  assert.deepEqual(appleListingProblems('en-US', valid), [])
})

test('missing text, long text and other platforms are each reported', () => {
  assert.deepEqual(
    appleListingProblems('en-US', {
      ...valid,
      subtitle: '',
      keywords: 'x'.repeat(101),
      fullDescription: 'Add the free Android app.',
    }),
    [
      'en-US: subtitle is missing',
      'en-US: fullDescription names another platform (Android)',
      'en-US: keywords is 101 characters; the limit is 100',
    ],
  )
})

test('the committed App Store listing and its screenshots can be published', () => {
  const manifest = JSON.parse(
    readFileSync('store-assets/manifest.json', 'utf8'),
  ) as { apple: Array<{ file: string }> }
  checkAppleListing('store-assets', manifest.apple)
})
