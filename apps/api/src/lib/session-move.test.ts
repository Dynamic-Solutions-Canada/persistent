import assert from 'node:assert/strict'
import { test } from 'node:test'

process.env.DATABASE_URL ??= 'postgresql://localhost:5432/test'
const {
  MOVE_CODE_TTL_MS,
  isRequestFor,
  moveCodes,
  safeReturnPath,
  sessionMoveConfig,
} = await import('./session-move.js')
const { hashToken } = await import('./handoff-codes.js')

const target = 'https://persistent-reminders.app'
const source = 'https://persistent.dynamic-solutions.ca'

test('moving is on only for a configured target with exactly one https origin to move from', () => {
  assert.deepEqual(sessionMoveConfig(target, [target, source]), {
    target,
    source,
  })
  assert.deepEqual(sessionMoveConfig(`${target}/`, [`${source}/`, target]), {
    target,
    source,
  })
  // Off: unset, not one of the origins, nothing to move from, or ambiguous.
  assert.equal(sessionMoveConfig(undefined, [target, source]), null)
  assert.equal(
    sessionMoveConfig('https://elsewhere.example', [target, source]),
    null,
  )
  assert.equal(sessionMoveConfig(target, [target]), null)
  assert.equal(
    sessionMoveConfig(target, [target, source, 'https://third.example']),
    null,
  )
  // Local http origins never count, as in a development checkout.
  assert.deepEqual(
    sessionMoveConfig(target, [target, source, 'http://localhost:5173']),
    { target, source },
  )
})

test('the host check compares the Host header with the origin', () => {
  assert.equal(isRequestFor('persistent-reminders.app', target), true)
  assert.equal(isRequestFor('Persistent-Reminders.app', target), true)
  assert.equal(isRequestFor('persistent.dynamic-solutions.ca', target), false)
  assert.equal(isRequestFor(undefined, target), false)
})

test('only safe root-relative paths survive a move', () => {
  assert.equal(safeReturnPath('/reminders/abc?x=1'), '/reminders/abc?x=1')
  for (const unsafe of [
    undefined,
    '',
    'https://evil.example/',
    '//evil.example/',
    '/\\evil.example',
    '/a b',
    '/a\nb',
    '/api/auth/me',
    '/api',
    ['/'],
  ]) {
    assert.equal(safeReturnPath(unsafe), '/', String(unsafe))
  }
})

test('a code works once, only with the state it was bound to', () => {
  const state = 'state-of-this-browser'
  const code = moveCodes.issue('user-1', hashToken(state))

  assert.equal(moveCodes.consume(code, 'another-browser-state'), null)
  // The failed attempt spent it.
  assert.equal(moveCodes.consume(code, state), null)

  const fresh = moveCodes.issue('user-1', hashToken(state))
  assert.equal(moveCodes.consume(fresh, state), 'user-1')
  assert.equal(moveCodes.consume(fresh, state), null)
})

test('an expired code is refused', () => {
  const state = 'state'
  const now = Date.now()
  const code = moveCodes.issue('user-1', hashToken(state), now)
  assert.equal(moveCodes.consume(code, state, now + MOVE_CODE_TTL_MS), null)
})
