import assert from 'node:assert/strict'
import { test } from 'node:test'
import { configureLocale } from '../localization/i18n.js'
import { repeatRule } from './scheduleSummary.js'

test('the repeat rule drops the time the next firing already shows', () => {
  configureLocale('en-US', 'en-US')
  const at = { timesOfDay: ['21:00'] }
  assert.equal(repeatRule({ kind: 'daily', ...at }, '12h'), 'Every day')
  assert.equal(
    repeatRule({ kind: 'daily', skipWeekends: true, ...at }, '12h'),
    'Weekdays',
  )
  assert.equal(
    repeatRule({ kind: 'weekly', daysOfWeek: [0], ...at }, '12h'),
    'Every Sun',
  )
  assert.equal(
    repeatRule({ kind: 'interval', everyNDays: 14, ...at }, '12h'),
    'Every 14 days',
  )
  assert.equal(
    repeatRule({ kind: 'monthly', daysOfMonth: [1], ...at }, '12h'),
    'Monthly on the 1st',
  )
})

test('several times a day keep their times, and one-offs have no rule', () => {
  configureLocale('en-US', 'en-US')
  assert.equal(
    repeatRule({ kind: 'daily', timesOfDay: ['08:00', '20:00'] }, '12h'),
    'Every day at 8:00 AM, 8:00 PM',
  )
  assert.equal(repeatRule({ kind: 'once', timesOfDay: ['09:00'] }, '12h'), null)
  assert.equal(repeatRule({ kind: 'never', timesOfDay: [] }, '12h'), null)
})
