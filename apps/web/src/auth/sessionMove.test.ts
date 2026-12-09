import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CARRY_PREFIX,
  MAX_CARRY_LENGTH,
  applyCarriedPreferences,
  MOVE_ATTEMPT_LIMIT,
  MOVE_ATTEMPT_WINDOW_MS,
  buildCarry,
  claimMoveAttempt,
  handoffUrl,
  moveSurface,
  parseCarry,
  shouldMove,
} from './sessionMove.js'
import {
  LIST_VIEW_KEY,
  OFFLINE_SESSION_KEY,
  SETTINGS_KEY,
} from '../lib/deviceStorage.js'

/** A Storage stand-in over a plain map. */
function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial))
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  }
}

test('a carry holds device preferences and never session or cached data', () => {
  const storage = memoryStorage({
    [SETTINGS_KEY]: '{"theme":"dark"}',
    [OFFLINE_SESSION_KEY]: '{"user":"secret"}',
  })
  const carry = buildCarry(storage)
  assert.ok(carry?.startsWith(CARRY_PREFIX))
  assert.deepEqual(parseCarry(`#${carry}`), {
    [SETTINGS_KEY]: '{"theme":"dark"}',
  })
})

test('nothing to carry gives no fragment', () => {
  assert.equal(buildCarry(memoryStorage()), null)
})

test('a large preference is left behind rather than overflowing the fragment', () => {
  const storage = memoryStorage({
    [SETTINGS_KEY]: '{"theme":"dark"}',
    [LIST_VIEW_KEY]: 'x'.repeat(5_900),
  })
  const carry = buildCarry(storage) ?? ''
  assert.ok(carry.length <= MAX_CARRY_LENGTH)
  assert.equal(parseCarry(carry)?.[SETTINGS_KEY], '{"theme":"dark"}')
})

test('a carry is untrusted: unknown keys and non-string values are dropped', () => {
  const forged =
    CARRY_PREFIX +
    Buffer.from(
      JSON.stringify({
        [SETTINGS_KEY]: '{"theme":"light"}',
        [OFFLINE_SESSION_KEY]: 'forged',
        other: 'x',
        'persistent-hide-native-apps-banner': 1,
      }),
    ).toString('base64url')
  assert.deepEqual(parseCarry(forged), { [SETTINGS_KEY]: '{"theme":"light"}' })
  assert.equal(parseCarry('#persistent-move=***'), null)
  assert.equal(parseCarry('#settings'), null)
})

test('carried preferences fill only missing keys, and the fragment is removed', () => {
  const carry =
    CARRY_PREFIX +
    Buffer.from(
      JSON.stringify({
        [SETTINGS_KEY]: '{"theme":"dark"}',
        [LIST_VIEW_KEY]: '{"carried":true}',
      }),
    ).toString('base64url')
  const localStorage = memoryStorage({ [LIST_VIEW_KEY]: '{"own":true}' })
  const replaced: string[] = []
  applyCarriedPreferences({
    location: { hash: `#${carry}`, pathname: '/settings', search: '?a=1' },
    history: {
      state: null,
      replaceState: (_state: unknown, _title: string, url: string) =>
        void replaced.push(url),
    },
    localStorage,
  } as unknown as Window)

  assert.equal(localStorage.values.get(SETTINGS_KEY), '{"theme":"dark"}')
  assert.equal(localStorage.values.get(LIST_VIEW_KEY), '{"own":true}')
  assert.deepEqual(replaced, ['/settings?a=1'])
})

test('an ordinary fragment is left alone', () => {
  const replaced: string[] = []
  applyCarriedPreferences({
    location: { hash: '#export', pathname: '/settings', search: '' },
    history: { state: null, replaceState: () => void replaced.push('x') },
    localStorage: memoryStorage(),
  } as unknown as Window)
  assert.deepEqual(replaced, [])
})

test('native hosts move themselves; installed apps and tabs are told apart', () => {
  assert.equal(
    moveSurface({ native: true, desktop: false, standalone: true }),
    'android',
  )
  assert.equal(
    moveSurface({ native: false, desktop: true, standalone: false }),
    'desktop',
  )
  assert.equal(
    moveSurface({ native: false, desktop: false, standalone: true }),
    'installed',
  )
  assert.equal(
    moveSurface({ native: false, desktop: false, standalone: false }),
    'browser',
  )
})

test('a page moves only online, over https, with nothing queued, when told to', () => {
  const base = {
    moveTo: 'https://persistent-reminders.app',
    origin: 'https://persistent.dynamic-solutions.ca',
    online: true,
    pendingWrites: false,
  }
  assert.equal(shouldMove(base), true)
  assert.equal(shouldMove({ ...base, moveTo: null }), false)
  assert.equal(shouldMove({ ...base, origin: base.moveTo }), false)
  assert.equal(shouldMove({ ...base, origin: 'http://localhost:5173' }), false)
  assert.equal(shouldMove({ ...base, online: false }), false)
  assert.equal(shouldMove({ ...base, pendingWrites: true }), false)
})

test('the handoff starts on the target, keeping the path and the carry', () => {
  assert.equal(
    handoffUrl(
      'https://persistent-reminders.app',
      '/reminders/a?b=1',
      'persistent-move=abc',
    ),
    'https://persistent-reminders.app/api/auth/move/start?path=%2Freminders%2Fa%3Fb%3D1#persistent-move=abc',
  )
})

test('repeated moves that keep returning here stop at the limit, until the window passes', () => {
  // An Android host that restarts on the original address after every move would otherwise
  // ask to move again on each load, restarting its screen about once a second.
  const storage = memoryStorage()
  const start = 1_000_000

  for (let attempt = 0; attempt < MOVE_ATTEMPT_LIMIT; attempt += 1) {
    assert.equal(claimMoveAttempt(storage, start + attempt), true)
  }
  assert.equal(claimMoveAttempt(storage, start + 10), false)
  assert.equal(claimMoveAttempt(storage, start + 20), false)

  assert.equal(claimMoveAttempt(storage, start + MOVE_ATTEMPT_WINDOW_MS), true)
})

test('a move is refused when storage cannot record it, and a bad record starts over', () => {
  const broken = {
    getItem: () => null,
    setItem: () => {
      throw new Error('quota')
    },
  }
  assert.equal(claimMoveAttempt(broken, 0), false)

  const storage = memoryStorage({ 'persistent.move.attempts': 'not json' })
  assert.equal(claimMoveAttempt(storage, 5), true)
  assert.deepEqual(
    JSON.parse(storage.values.get('persistent.move.attempts') ?? ''),
    { firstAtMs: 5, count: 1 },
  )
})
