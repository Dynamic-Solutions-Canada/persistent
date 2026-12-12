import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
      'en-US: keywords is 101 bytes; the limit is 100',
    ],
  )
})

test('other stores are caught, and ordinary words are not', () => {
  const names = (fullDescription: string) =>
    appleListingProblems('en-US', { ...valid, fullDescription }).length
  for (const text of [
    'Also on Windows.',
    'Get it in the Play Store.',
    'Made by Microsoft.',
    'Runs on a Chromebook.',
  ])
    assert.equal(names(text), 1, text)
  assert.equal(names('Pick time windows that suit you.'), 0)
})

test('keywords are counted in bytes, as the store counts them', () => {
  assert.deepEqual(
    appleListingProblems('ja-JP', { ...valid, keywords: '薬'.repeat(34) }),
    ['ja-JP: keywords is 102 bytes; the limit is 100'],
  )
})

test('keywords may not have spaces beside the commas', () => {
  assert.equal(
    appleListingProblems('en-US', { ...valid, keywords: 'reminders, nag' })
      .length,
    1,
  )
})

test('an emptied listing fails instead of passing with nothing checked', () => {
  const root = mkdtempSync(join(tmpdir(), 'apple-listing-'))
  mkdirSync(join(root, 'apple'))
  writeFileSync(join(root, 'apple/listings.json'), '{"locales":{}}')
  assert.throws(
    () => checkAppleListing(root, []),
    /no en-US text; the manifest lists 0 screenshots/,
  )
})

test('the committed App Store listing and its screenshots can be published', () => {
  const manifest = JSON.parse(
    readFileSync('store-assets/manifest.json', 'utf8'),
  ) as { apple: Array<{ file: string }> }
  checkAppleListing('store-assets', manifest.apple)
})
