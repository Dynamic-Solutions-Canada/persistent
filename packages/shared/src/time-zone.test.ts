import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  isValidTimeZone,
  signInTimeZoneSchema,
  timeZoneSchema,
} from './time-zone.js'

test('IANA zones and UTC are valid; platform ids and junk are not', () => {
  assert.equal(isValidTimeZone('America/Toronto'), true)
  assert.equal(isValidTimeZone('Africa/Lagos'), true)
  // The schema default for accounts that never sent a zone.
  assert.equal(isValidTimeZone('UTC'), true)
  // What a native Windows client would have sent: it empties every schedule.
  assert.equal(isValidTimeZone('Eastern Standard Time'), false)
  assert.equal(isValidTimeZone(''), false)
  assert.equal(isValidTimeZone(undefined), false)
  assert.equal(isValidTimeZone(`Africa/${'x'.repeat(80)}`), false)
})

test('a preference change rejects a zone the runtime does not know', () => {
  assert.equal(timeZoneSchema.safeParse('Asia/Tokyo').success, true)
  assert.equal(timeZoneSchema.safeParse('Mars/Olympus_Mons').success, false)
})

test('a sign-in with an unknown zone still signs in, without the zone', () => {
  assert.equal(signInTimeZoneSchema.parse('Europe/Paris'), 'Europe/Paris')
  assert.equal(signInTimeZoneSchema.parse('Eastern Standard Time'), undefined)
  assert.equal(signInTimeZoneSchema.parse(undefined), undefined)
})
