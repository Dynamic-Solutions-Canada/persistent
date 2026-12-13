import { test } from 'node:test'
import assert from 'node:assert/strict'
import { catalogs } from '@persistent/shared'
import { ALARM_GRANTS, IOS_ALARM_GRANTS, routeFor } from './alarmGrants.js'

// The repo's catalog audit only sees literal tr() calls; this copy is data, so check it here.
test('every grant explanation has a catalog entry', () => {
  const english = catalogs['en-US']!
  for (const copy of [...ALARM_GRANTS, ...IOS_ALARM_GRANTS]) {
    const keys = [
      copy.title,
      copy.consequence,
      copy.why,
      copy.manualPath,
      ...Object.values(copy.instructions),
    ]
    for (const key of keys) assert.ok(english[key!], `${copy.grant}: ${key}`)
  }
})

test('iOS asks for alarms with a prompt first, Android only in settings', () => {
  assert.equal(routeFor('exactAlarms', false, 'ios'), 'prompt')
  assert.equal(routeFor('exactAlarms', true, 'ios'), 'settings')
  assert.equal(routeFor('exactAlarms', false, 'android'), 'settings')
})

test('iOS wording never names Android', () => {
  for (const copy of IOS_ALARM_GRANTS)
    assert.doesNotMatch(JSON.stringify(copy), /Android|phone/i)
})
