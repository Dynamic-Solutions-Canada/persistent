import assert from 'node:assert/strict'
import { test } from 'node:test'
import { configureLocale } from '../localization/i18n.js'
import { repeatRule, scheduleSummary } from './scheduleSummary.js'

const START = '2026-03-14'

test('the repeat rule drops the time the next firing already shows', () => {
  configureLocale('en-US', 'en-US')
  const at = { timesOfDay: ['21:00'] }
  assert.equal(repeatRule({ kind: 'daily', ...at }, '12h', START), 'Every day')
  assert.equal(
    repeatRule({ kind: 'daily', skipWeekends: true, ...at }, '12h', START),
    'Weekdays',
  )
  assert.equal(
    repeatRule({ kind: 'weekly', daysOfWeek: [0], ...at }, '12h', START),
    'Every Sun',
  )
  assert.equal(
    repeatRule({ kind: 'interval', everyNDays: 14, ...at }, '12h', START),
    'Every 14 days',
  )
  assert.equal(
    repeatRule({ kind: 'monthly', daysOfMonth: [1], ...at }, '12h', START),
    'Monthly on the 1st',
  )
})

test('several times a day keep their times, and one-offs have no rule', () => {
  configureLocale('en-US', 'en-US')
  assert.equal(
    repeatRule({ kind: 'daily', timesOfDay: ['08:00', '20:00'] }, '12h', START),
    'Every day at 8:00 AM, 8:00 PM',
  )
  assert.equal(
    repeatRule({ kind: 'once', timesOfDay: ['09:00'] }, '12h', START),
    null,
  )
  assert.equal(
    repeatRule({ kind: 'never', timesOfDay: [] }, '12h', START),
    null,
  )
})

test('every-N counts and yearly read naturally, with 1 keeping the old wording', () => {
  configureLocale('en-US', 'en-US')
  const at = { timesOfDay: ['09:00'] }
  assert.equal(
    repeatRule({ kind: 'daily', every: 3, ...at }, '12h', START),
    'Every 3 days',
  )
  assert.equal(
    repeatRule(
      { kind: 'weekly', every: 2, daysOfWeek: [1, 5], ...at },
      '12h',
      START,
    ),
    'Every 2 weeks on Mon, Fri',
  )
  assert.equal(
    repeatRule(
      { kind: 'monthly', every: 3, daysOfMonth: [15], ...at },
      '12h',
      START,
    ),
    'Every 3 months on the 15th',
  )
  assert.equal(
    repeatRule({ kind: 'yearly', ...at }, '12h', START),
    'Every year on Mar 14',
  )
  assert.equal(
    scheduleSummary({ kind: 'yearly', every: 2, ...at }, '12h', START),
    'Every 2 years on Mar 14 at 9:00 AM',
  )
  assert.equal(
    scheduleSummary(
      { kind: 'weekly', every: 2, daysOfWeek: [1], ...at },
      '12h',
      START,
    ),
    'Every 2 weeks on Mon at 9:00 AM',
  )
})
