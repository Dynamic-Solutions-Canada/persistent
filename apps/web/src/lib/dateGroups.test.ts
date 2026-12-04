import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dateGroupOf } from './dateGroups.js'

// Thursday, December 17, 2026, with weeks starting on Sunday.
const now = new Date(2026, 11, 17, 9, 0)
const day = (month: number, date: number, year = 2026) =>
  new Date(year, month, date, 15, 0)
const group = (date: Date) => dateGroupOf(date, now, 0)

test('looking back follows Explorer’s calendar groups', () => {
  assert.equal(group(day(11, 17)), 'today')
  assert.equal(group(day(11, 16)), 'yesterday')
  assert.equal(group(day(11, 14)), 'earlierThisWeek') // Monday this week
  assert.equal(group(day(11, 8)), 'lastWeek')
  assert.equal(group(day(11, 2)), 'earlierThisMonth')
  assert.equal(group(day(10, 20)), 'lastMonth')
  assert.equal(group(day(2, 1)), 'earlierThisYear')
  assert.equal(group(day(11, 30, 2025)), 'longAgo')
})

test('looking ahead mirrors them', () => {
  assert.equal(group(day(11, 18)), 'tomorrow')
  assert.equal(group(day(11, 19)), 'laterThisWeek') // Saturday this week
  assert.equal(group(day(11, 22)), 'nextWeek')
  assert.equal(group(day(11, 30)), 'laterThisMonth')
  assert.equal(group(day(0, 20, 2027)), 'nextMonth')
  assert.equal(group(day(1, 20, 2027)), 'nextYearOrLater')
})

test('the narrower period wins, as in Explorer', () => {
  // Monday, November 30 is last week (Nov 29 to Dec 5 with Sunday starts)
  // seen from Thursday, December 10, even though it is also last month.
  assert.equal(
    dateGroupOf(day(10, 30), new Date(2026, 11, 10, 9), 0),
    'lastWeek',
  )
})

test('the week can start on Monday', () => {
  // Sunday, December 13 opens this week when weeks start on Sunday, but with
  // Monday starts it closes the week before.
  assert.equal(dateGroupOf(day(11, 13), now, 0), 'earlierThisWeek')
  assert.equal(dateGroupOf(day(11, 13), now, 1), 'lastWeek')
})

test('a time zone puts a date on that zone’s calendar', () => {
  // Seen from noon UTC on Dec 17, 03:30 UTC on Dec 18 is still Dec 17 in
  // Toronto (22:30, "today") but already Dec 18 in Tokyo (12:30, "tomorrow"),
  // whatever this device's own zone is.
  const instant = new Date(Date.UTC(2026, 11, 18, 3, 30))
  const nowUtc = new Date(Date.UTC(2026, 11, 17, 12, 0))
  assert.equal(dateGroupOf(instant, nowUtc, 0, 'America/Toronto'), 'today')
  assert.equal(dateGroupOf(instant, nowUtc, 0, 'Asia/Tokyo'), 'tomorrow')
})
