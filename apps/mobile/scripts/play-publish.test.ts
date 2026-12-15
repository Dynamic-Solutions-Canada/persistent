/**
 * Pure policy and mock-API request tests for the Play publisher. Cover release
 * notes, version-code checks and atomic production publication plus testing-track
 * retirement. Live Play availability still needs separate verification.
 */
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
  parseArgs,
  parseList,
  playNotesFrom,
  highestVersionCode,
  describeTracks,
  listingFromJson,
  listingProblems,
  describeListingDiff,
  LISTING_LIMITS,
  pngSize,
  pngHasAlpha,
  screenshotProblems,
  findRelease,
  promotionBlocker,
  trackPreconditionHelp,
  withReleaseNotes,
  // @ts-expect-error - plain .mjs script, no type declarations
} from './play-publish.mjs'
import { mkdirSync, mkdtempSync, writeFileSync as writeFile } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir as osTempDir } from 'node:os'
import { join as joinPath } from 'node:path'
// @ts-expect-error - plain .mjs script, no type declarations
import { playJson } from '../../../scripts/release/notes.mjs'
// @ts-expect-error - dependency-free Node script has no generated declarations
import { PlayMetadata } from './play-metadata.mjs'

/** Folders made by makeTempDir in the running test, removed once it finishes. */
const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

/**
 * Creates a fresh folder under the OS temp dir that is deleted after the current test,
 * whether it passes or fails. The publish fixtures copy the store artwork (tens of MB),
 * so a leaked folder per run fills /tmp quickly. Call it only inside a test: a folder
 * made while the file loads would be removed after the first test.
 *
 * @param prefix Folder name prefix, e.g. 'play-publish-'.
 * @returns The absolute path of the new folder.
 */
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(joinPath(osTempDir(), prefix))
  tempDirs.push(dir)
  return dir
}

/** The 0.29.0 notes as release.yml hands them to the publisher, built from release-notes/. */
function localizedNotesFile(): string {
  const path = joinPath(makeTempDir('play-notes-'), '0.29.0.json')
  writeFile(path, JSON.stringify(playJson('product', '0.29.0')))
  return path
}

/** Minimal valid PNG header: signature + IHDR with the given size/colour type. */
function fakePng(width: number, height: number, colorType = 2): Buffer {
  const buf = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12)
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf.writeUInt8(8, 24)
  buf.writeUInt8(colorType, 25)
  return buf
}

describe('parseArgs', () => {
  it('reads flag/value pairs', () => {
    assert.deepEqual(
      parseArgs(['--aab', 'app.aab', '--tracks', 'internal,alpha']),
      {
        aab: 'app.aab',
        tracks: 'internal,alpha',
      },
    )
  })

  it('treats a flag with no value as a boolean', () => {
    assert.deepEqual(parseArgs(['--check', '--version-code', '40']), {
      check: true,
      'version-code': '40',
    })
  })

  it('ignores positional noise', () => {
    assert.deepEqual(parseArgs(['stray', '--status', 'draft']), {
      status: 'draft',
    })
  })
})

describe('parseList', () => {
  it('splits, trims and dedupes', () => {
    assert.deepEqual(parseList(' internal, alpha ,internal'), [
      'internal',
      'alpha',
    ])
  })

  it('returns nothing for empty input', () => {
    assert.deepEqual(parseList(''), [])
    assert.deepEqual(parseList(undefined), [])
  })
})

describe('playNotesFrom', () => {
  const notes = [
    "## What's changed",
    '',
    '- Alarms survive a reboot',
    '- Snooze picker remembers the last choice',
    '',
    '**Full changelog**: https://github.com/x/y/compare/v1...v2',
  ].join('\n')

  it('strips the heading and the compare link', () => {
    assert.equal(
      playNotesFrom(notes),
      '- Alarms survive a reboot\n- Snooze picker remembers the last choice',
    )
  })

  it('never exceeds the limit', () => {
    const many = Array.from(
      { length: 200 },
      (_, i) => `- Change number ${i}`,
    ).join('\n')
    const result = playNotesFrom(many)
    assert.ok(
      result.length <= 500,
      `expected <= 500 chars, got ${result.length}`,
    )
  })

  it('truncates on a line boundary, keeping whole entries', () => {
    const long = [
      '- ' + 'a'.repeat(300),
      '- ' + 'b'.repeat(300),
      '- ' + 'c'.repeat(10),
    ].join('\n')
    const result = playNotesFrom(long)
    // Only the first line fits in 500; a partial second line would read as a
    // sentence that stops mid-word in the Play listing.
    assert.equal(result, '- ' + 'a'.repeat(300))
  })

  it('keeps a single over-long line rather than dropping the notes', () => {
    const result = playNotesFrom('- ' + 'x'.repeat(900))
    assert.equal(result.length, 500)
    assert.ok(result.endsWith('…'))
  })

  it('falls back to generic text when nothing survives', () => {
    assert.equal(
      playNotesFrom("## What's changed\n\n"),
      'Bug fixes and improvements.',
    )
    assert.equal(playNotesFrom(''), 'Bug fixes and improvements.')
  })
})

describe('highestVersionCode', () => {
  it('spans every track and release', () => {
    const tracks = [
      {
        track: 'internal',
        releases: [{ versionCodes: ['39'] }, { versionCodes: ['41'] }],
      },
      { track: 'alpha', releases: [{ versionCodes: ['40'] }] },
    ]
    assert.equal(highestVersionCode(tracks), 41)
  })

  it('is 0 when Play has nothing', () => {
    assert.equal(highestVersionCode([]), 0)
    assert.equal(highestVersionCode(undefined), 0)
    assert.equal(highestVersionCode([{ track: 'internal' }]), 0)
  })
})

describe('describeTracks', () => {
  it('renders one line per track', () => {
    const out = describeTracks([
      {
        track: 'internal',
        releases: [{ versionCodes: ['40'], status: 'completed' }],
      },
      { track: 'production', releases: [] },
    ])
    assert.equal(out, '  internal: 40 (completed)\n  production: (empty)')
  })

  it('says so when no track has a release', () => {
    assert.match(describeTracks([]), /no tracks/)
  })
})

describe('listingFromJson', () => {
  const source = {
    schemaVersion: 1,
    locales: {
      'en-US': {
        title: 'Persistent: Reminders That Nag',
        shortDescription: 'Reminders that nag until you confirm them done.',
        fullDescription: 'Line one.\n\nLine two.',
      },
      'fr-CA': { copyFrom: 'fr-FR' },
    },
  }

  it('takes the English short and full descriptions', () => {
    const listing = listingFromJson(source)
    assert.equal(
      listing.shortDescription,
      'Reminders that nag until you confirm them done.',
    )
    // Play renders the paragraph breaks; collapsing them would reflow the listing.
    assert.equal(listing.fullDescription, 'Line one.\n\nLine two.')
  })

  it('throws rather than returning a partial listing', () => {
    const noFull = structuredClone(source)
    delete (noFull.locales['en-US'] as Record<string, string>).fullDescription
    assert.throws(() => listingFromJson(noFull), /fullDescription/)
    assert.throws(() => listingFromJson({ locales: {} }), /shortDescription/)
  })
})

describe('listingProblems', () => {
  it('passes copy inside the limits', () => {
    assert.deepEqual(
      listingProblems({ shortDescription: 'Short.', fullDescription: 'Full.' }),
      [],
    )
  })

  it('catches an over-long description — the bug a hand-written count missed', () => {
    const problems = listingProblems({
      shortDescription: 'ok',
      fullDescription: 'x'.repeat(LISTING_LIMITS.fullDescription + 1),
    })
    assert.equal(problems.length, 1)
    assert.match(problems[0], /fullDescription is 4001 characters/)
  })

  it('treats an empty field as a problem — Play reads it as "clear this"', () => {
    const problems = listingProblems({
      shortDescription: '',
      fullDescription: 'Full.',
    })
    assert.match(problems[0], /shortDescription is empty/)
  })

  it('counts characters the way a person does, not UTF-16 units', () => {
    // An em dash and a bullet are one character each; the description is full of
    // both, so a naive .length would over-count and reject valid copy.
    assert.deepEqual(
      listingProblems({ shortDescription: '— • ✓', fullDescription: 'ok' }),
      [],
    )
  })
})

describe('describeListingDiff', () => {
  it('names the fields that would change', () => {
    const out = describeListingDiff(
      { shortDescription: 'old', fullDescription: 'same' },
      { shortDescription: 'new copy', fullDescription: 'same' },
    )
    assert.match(out, /shortDescription: CHANGED \(3 -> 8\/80 chars\)/)
    assert.match(out, /fullDescription: unchanged \(4\/4000 chars\)/)
  })

  it('handles Play returning no listing at all', () => {
    assert.match(
      describeListingDiff(undefined, {
        shortDescription: 'a',
        fullDescription: 'b',
      }),
      /CHANGED \(0 -> 1/,
    )
  })
})

describe('screenshot checks', () => {
  it('reads dimensions out of the PNG header', () => {
    assert.deepEqual(pngSize(fakePng(1120, 2495)), {
      width: 1120,
      height: 2495,
    })
  })

  it('rejects anything that is not a PNG', () => {
    assert.equal(pngSize(Buffer.from('not an image at all, just bytes')), null)
  })

  it('spots an alpha channel — Play rejects the upload for it', () => {
    assert.equal(pngHasAlpha(fakePng(960, 2142, 6)), true) // RGBA
    assert.equal(pngHasAlpha(fakePng(960, 2142, 4)), true) // grey + alpha
    assert.equal(pngHasAlpha(fakePng(960, 2142, 2)), false) // RGB, what Play wants
  })

  // Both sizes are within Play's 2:1 aspect limit; 1080x2160 sits exactly on it.
  it('passes a healthy set', () => {
    const shots = [
      { name: '00.png', bytes: fakePng(1080, 2160) },
      { name: '01.png', bytes: fakePng(1080, 1920) },
    ]
    assert.deepEqual(screenshotProblems(shots), [])
  })

  it("names the offending file, since Play's own error does not", () => {
    const shots = [
      { name: 'good.png', bytes: fakePng(1080, 1920) },
      { name: 'alpha.png', bytes: fakePng(960, 2142, 6) },
      { name: 'tiny.png', bytes: fakePng(200, 400) },
    ]
    const problems = screenshotProblems(shots)
    assert.ok(
      problems.some(
        (p: string) => p.startsWith('alpha.png') && /alpha channel/.test(p),
      ),
    )
    assert.ok(
      problems.some(
        (p: string) => p.startsWith('tiny.png') && /320-3840/.test(p),
      ),
    )
    assert.ok(!problems.some((p: string) => p.startsWith('good.png')))
  })

  it("enforces Play's 2-8 count", () => {
    const one = [{ name: 'a.png', bytes: fakePng(1080, 1920) }]
    assert.ok(
      screenshotProblems(one).some((p: string) =>
        /2-8 phone screenshots/.test(p),
      ),
    )
    const nine = Array.from({ length: 9 }, (_, i) => ({
      name: `${i}.png`,
      bytes: fakePng(1080, 1920),
    }))
    assert.ok(
      screenshotProblems(nine).some((p: string) =>
        /2-8 phone screenshots/.test(p),
      ),
    )
  })
})

/**
 * Integration coverage for the request sequence itself — the part that replaced
 * a third-party publish action, and the part unit tests of pure helpers cannot
 * reach. A local mock stands in for both the OAuth endpoint and the Play API.
 */
describe('findRelease', () => {
  const tracks = [
    {
      track: 'internal',
      releases: [
        {
          name: '0.21.1',
          versionCodes: ['45'],
          releaseNotes: [{ language: 'en-US', text: 'internal notes' }],
        },
      ],
    },
    {
      track: 'alpha',
      releases: [
        {
          name: '0.21.1 alpha',
          versionCodes: ['45'],
          releaseNotes: [{ language: 'en-US', text: 'alpha notes' }],
        },
      ],
    },
  ]

  it('finds the release carrying a versionCode', () => {
    assert.equal(findRelease(tracks, 45)?.release.name, '0.21.1')
  })

  it('prefers the named track when the build sits on several', () => {
    // The notes differ per track, and a promotion carries them forward, so which
    // copy wins is a visible difference rather than a tie-break detail.
    const found = findRelease(tracks, 45, 'alpha')
    assert.equal(found?.track, 'alpha')
    assert.equal(found?.release.releaseNotes[0].text, 'alpha notes')
  })

  it('returns null for a code Play has never seen', () => {
    assert.equal(findRelease(tracks, 99), null)
  })

  it('compares codes as strings and numbers alike', () => {
    assert.equal(findRelease(tracks, '45')?.track, 'internal')
  })
})

describe('promotionBlocker', () => {
  it('allows a first release to an empty track', () => {
    assert.equal(
      promotionBlocker(
        [{ track: 'alpha', releases: [{ versionCodes: ['45'] }] }],
        45,
        'production',
      ),
      null,
    )
  })

  it('allows promoting the same code the track already serves', () => {
    // Re-running a promotion should be harmless, not an error: it is how a
    // half-finished rollout gets finished.
    const tracks = [
      { track: 'production', releases: [{ versionCodes: ['45'] }] },
    ]
    assert.equal(promotionBlocker(tracks, 45, 'production'), null)
  })

  it('refuses to move a track backwards', () => {
    // Play accepts this silently, and it would un-ship whatever production served.
    const tracks = [
      { track: 'production', releases: [{ versionCodes: ['46'] }] },
    ]
    assert.match(
      String(promotionBlocker(tracks, 45, 'production')),
      /would move it backwards/,
    )
  })
})

describe('withReleaseNotes', () => {
  it('replaces the notes and keeps the rest of the release', () => {
    const next = withReleaseNotes(
      {
        name: '0.22.0',
        versionCodes: ['46'],
        status: 'completed',
        releaseNotes: [{ language: 'en-US', text: 'old' }],
      },
      'new',
    )
    assert.deepEqual(next.versionCodes, ['46'])
    assert.equal(next.name, '0.22.0')
    assert.equal(next.status, 'completed')
    assert.deepEqual(next.releaseNotes, [{ language: 'en-US', text: 'new' }])
  })

  it('preserves a staged rollout rather than completing it', () => {
    // The write is a whole-release replace, so dropping userFraction/status here
    // would push a deliberately-held rollout out to everyone.
    const next = withReleaseNotes(
      { versionCodes: ['46'], status: 'inProgress', userFraction: 0.2 },
      'new',
    )
    assert.equal(next.status, 'inProgress')
    assert.equal(next.userFraction, 0.2)
  })

  it('does not invent a userFraction on a full release', () => {
    assert.equal(
      'userFraction' in
        withReleaseNotes({ versionCodes: ['46'], status: 'completed' }, 'new'),
      false,
    )
  })
})

describe('trackPreconditionHelp', () => {
  it('explains an ineligible track, naming the closed-testing rule first', () => {
    const help = String(
      trackPreconditionHelp('production', 'FAILED_PRECONDITION'),
    )
    assert.match(help, /production/)
    assert.match(help, /12 testers/)
    assert.match(help, /14 continuous days/)
    // The reader's first question after a failed write is what it broke.
    assert.match(help, /the track is untouched/)
  })

  it('says nothing about unrelated failures', () => {
    assert.equal(trackPreconditionHelp('production', 'PERMISSION_DENIED'), null)
  })
})

describe('publish request sequence', () => {
  type Call = { method: string; path: string; body: string }

  async function runPublish(
    args: string[],
    opts: {
      commitFailsForReview?: boolean
      existingTracks?: unknown[]
      existingListing?: unknown
      trackWriteFails?: string
      trackWriteFailsOn?: string
    } = {},
  ): Promise<{
    calls: Call[]
    stdout: string
    stderr: string
    code: number | null
  }> {
    const http = await import('node:http')
    const { generateKeyPairSync } = await import('node:crypto')
    // spawn, not spawnSync: the mock server shares this process's event loop, so
    // a synchronous child would deadlock waiting for a reply that can't be sent.
    const { spawn } = await import('node:child_process')
    const { writeFileSync } = await import('node:fs')
    const { join } = await import('node:path')

    const calls: Call[] = []
    let commitAttempts = 0
    // Image count per listing image set, so a re-read after upload reflects the edit's
    // writes. Every set starts with two old screenshots.
    const imageCounts = new Map<string, number>()

    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        const path = req.url ?? ''
        const body = Buffer.concat(chunks)
        calls.push({
          method: req.method ?? '',
          path,
          body: body.toString('utf8').slice(0, 10000),
        })
        const json = (payload: unknown, status = 200) => {
          res.writeHead(status, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(payload))
        }
        if (path.endsWith('/token')) return json({ access_token: 'test-token' })
        if (path.endsWith('/bundles?uploadType=media'))
          return json({ versionCode: 40 })
        if (path.endsWith('/tracks') && req.method === 'GET')
          return json({ tracks: opts.existingTracks ?? [] })
        if (
          opts.trackWriteFails &&
          path.includes('/tracks/') &&
          req.method === 'PUT' &&
          (!opts.trackWriteFailsOn ||
            path.endsWith(`/tracks/${opts.trackWriteFailsOn}`))
        ) {
          return json(
            {
              error: {
                code: 400,
                message: 'Precondition check failed.',
                status: opts.trackWriteFails,
              },
            },
            400,
          )
        }
        if (path.includes(`/${'phoneScreenshots'}`)) {
          const set = path.replace(/^\/upload/, '').replace(/\?.*$/, '')
          const count = imageCounts.get(set) ?? 2
          if (req.method === 'GET')
            return json({
              images: Array.from({ length: count }, (_, i) => ({ id: `${i}` })),
            })
          if (req.method === 'DELETE') {
            imageCounts.set(set, 0)
            return json({})
          }
          imageCounts.set(set, count + 1)
          return json({ image: { id: 'new' } })
        }
        if (path.endsWith('/listings') && req.method === 'GET') {
          return json({
            listings: [{ language: 'en-US', video: 'https://youtu.be/promo' }],
          })
        }
        if (path.includes('/listings/') && req.method === 'GET') {
          return json(
            opts.existingListing ?? {
              language: 'en-US',
              title: 'Persistent: Reminders That Nag',
              shortDescription: 'The old short description.',
              fullDescription: 'The old full description.',
              video: 'https://youtu.be/promo',
            },
          )
        }
        if (path.includes(':commit')) {
          commitAttempts++
          if (
            opts.commitFailsForReview &&
            !path.includes('changesNotSentForReview')
          ) {
            return json(
              {
                error: {
                  message:
                    'Please set the query parameter changesNotSentForReview to true.',
                },
              },
              400,
            )
          }
          return json({ id: 'edit-1', commitAttempts })
        }
        if (path.endsWith('/edits') && req.method === 'POST')
          return json({ id: 'edit-1' })
        return json({})
      })
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    const base = `http://127.0.0.1:${port}`

    const { privateKey: pem } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    })
    const dir = makeTempDir('play-publish-')
    const aabPath = join(dir, 'app.aab')
    writeFileSync(aabPath, Buffer.alloc(1024, 7))
    const notesPath = join(dir, 'RELEASE_NOTES.md')
    writeFileSync(
      notesPath,
      "## What's changed\n\n- Alarms survive a reboot\n\n**Full changelog**: https://x/y\n",
    )
    const listingPath = join(dir, 'listings.json')
    writeFileSync(
      listingPath,
      JSON.stringify({
        schemaVersion: 1,
        locales: {
          'en-US': {
            shortDescription: 'Reminders that nag until you confirm them done.',
            fullDescription:
              'Every other reminder app lets you swipe away and forget.',
          },
        },
      }),
    )

    try {
      const child = spawn(
        'node',
        [
          'scripts/play-publish.mjs',
          ...args.map((a) =>
            a
              .replace('{aab}', aabPath)
              .replace('{notes}', notesPath)
              .replace('{listing}', listingPath),
          ),
        ],
        {
          cwd: new URL('..', import.meta.url).pathname,
          env: {
            ...process.env,
            PLAY_API_BASE: base,
            PLAY_SERVICE_ACCOUNT_JSON: JSON.stringify({
              client_email: 'ci@test.iam.gserviceaccount.com',
              private_key: pem,
              token_uri: `${base}/token`,
            }),
          },
        },
      )
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (c) => (stdout += c))
      child.stderr.on('data', (c) => (stderr += c))
      const code = await new Promise<number | null>((resolve) =>
        child.on('close', resolve),
      )
      return { calls, stdout, stderr, code }
    } finally {
      // Always close: a leaked listener keeps the test runner alive forever.
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }

  it('uploads once and attaches the same versionCode to every track in one edit', async () => {
    const { calls, stdout, code } = await runPublish([
      '--aab',
      '{aab}',
      '--tracks',
      'internal,alpha',
      '--version-name',
      '0.17.0',
      '--notes',
      '{notes}',
    ])
    assert.equal(code, 0, `expected success, stdout:\n${stdout}`)

    const edits = calls.filter(
      (c) => c.method === 'POST' && c.path.endsWith('/edits'),
    )
    const uploads = calls.filter((c) =>
      c.path.includes('/bundles?uploadType=media'),
    )
    const trackPuts = calls.filter(
      (c) => c.method === 'PUT' && c.path.includes('/tracks/'),
    )
    const commits = calls.filter((c) => c.path.includes(':commit'))

    assert.equal(edits.length, 1, 'exactly one edit')
    assert.equal(
      uploads.length,
      1,
      'the AAB is uploaded exactly once — Play rejects a reused versionCode',
    )
    assert.equal(commits.length, 1, 'exactly one commit')
    assert.deepEqual(
      trackPuts.map((c) => c.path.split('/tracks/')[1]),
      ['internal', 'alpha'],
      'both requested tracks are set',
    )

    // Every track carries the versionCode the upload returned, with the notes.
    for (const put of trackPuts) {
      const payload = JSON.parse(put.body)
      assert.deepEqual(payload.releases[0].versionCodes, ['40'])
      assert.equal(payload.releases[0].status, 'completed')
      assert.equal(payload.releases[0].name, '0.17.0')
      assert.equal(
        payload.releases[0].releaseNotes[0].text,
        '- Alarms survive a reboot',
      )
    }
    // All track writes happen inside the single edit, before the commit.
    assert.ok(calls.indexOf(trackPuts[1]) < calls.indexOf(commits[0]))
  })

  it('retries the commit without review submission when Play demands it', async () => {
    const { calls, code, stdout } = await runPublish(
      ['--aab', '{aab}', '--tracks', 'internal', '--version-name', '0.17.0'],
      { commitFailsForReview: true },
    )
    assert.equal(code, 0, `expected recovery, stdout:\n${stdout}`)
    const commits = calls.filter((c) => c.path.includes(':commit'))
    assert.equal(commits.length, 2)
    assert.ok(!commits[0].path.includes('changesNotSentForReview'))
    assert.ok(commits[1].path.includes('changesNotSentForReview=true'))
  })

  it('--check rejects a versionCode Play already has, and leaves no edit behind', async () => {
    const { calls, stderr, code } = await runPublish(
      ['--check', '--version-code', '40'],
      {
        existingTracks: [
          {
            track: 'internal',
            releases: [{ versionCodes: ['41'], status: 'completed' }],
          },
        ],
      },
    )
    assert.equal(code, 1)
    assert.match(stderr, /not higher than 41/)
    assert.match(stderr, /PLAY_VERSION_CODE_OFFSET to at least 2/)
    // The read-only probe must clean up its edit even on the failure path.
    assert.ok(
      calls.some(
        (c) => c.method === 'DELETE' && c.path.includes('/edits/edit-1'),
      ),
    )
  })

  it('--check passes and uploads nothing when the versionCode is clear', async () => {
    const { calls, code, stdout } = await runPublish(
      ['--check', '--version-code', '42'],
      {
        existingTracks: [
          {
            track: 'internal',
            releases: [{ versionCodes: ['41'], status: 'completed' }],
          },
        ],
      },
    )
    assert.equal(code, 0, stdout)
    assert.equal(calls.filter((c) => c.path.includes('/bundles')).length, 0)
    assert.match(stdout, /highest versionCode on Play: 41/)
  })

  it('--promote writes the destination track without uploading, carrying the notes over', async () => {
    const { calls, code, stdout } = await runPublish(
      [
        '--promote',
        '--version-code',
        '45',
        '--tracks',
        'production',
        '--from',
        'alpha',
      ],
      {
        existingTracks: [
          {
            track: 'internal',
            releases: [
              { name: '0.21.1', versionCodes: ['45'], status: 'completed' },
            ],
          },
          {
            track: 'alpha',
            releases: [
              {
                name: '0.21.1',
                versionCodes: ['45'],
                status: 'completed',
                releaseNotes: [
                  { language: 'en-US', text: 'Alarms survive a reboot' },
                ],
              },
            ],
          },
        ],
      },
    )
    assert.equal(code, 0, stdout)
    // The build is already on Play; re-uploading it is both pointless and rejected.
    assert.equal(calls.filter((c) => c.path.includes('/bundles')).length, 0)

    const puts = calls.filter(
      (c) => c.method === 'PUT' && c.path.includes('/tracks/production'),
    )
    assert.equal(puts.length, 1, 'exactly one track write')
    const body = JSON.parse(puts[0].body)
    assert.deepEqual(body.releases[0].versionCodes, ['45'])
    assert.equal(body.releases[0].status, 'completed')
    assert.equal(
      body.releases[0].releaseNotes[0].text,
      'Alarms survive a reboot',
    )
    assert.ok(calls.some((c) => c.path.includes(':commit')))
  })

  it('production-only promotion retires phone testing releases in the same edit without re-uploading', async () => {
    const { calls, code, stdout } = await runPublish(
      [
        '--promote',
        '--version-code',
        '49',
        '--tracks',
        'production',
        '--production-only',
      ],
      {
        existingTracks: [
          { track: 'production', releases: [{ versionCodes: ['47'] }] },
          {
            track: 'internal',
            releases: [
              {
                name: '0.25.0',
                versionCodes: ['49'],
                releaseNotes: [{ language: 'en-US', text: 'Quiet calls' }],
              },
            ],
          },
          { track: 'alpha', releases: [{ versionCodes: ['49'] }] },
          { track: 'beta', releases: [] },
          { track: 'wear:production', releases: [{ versionCodes: ['48'] }] },
        ],
      },
    )
    assert.equal(code, 0, stdout)
    assert.equal(
      calls.filter((call) => call.path.includes('/bundles')).length,
      0,
    )
    const writes = calls.filter((call) => call.method === 'PUT')
    assert.deepEqual(
      writes.map((call) => call.path.split('/tracks/')[1]),
      ['production', 'internal', 'alpha'],
    )
    const production = JSON.parse(writes[0].body)
    assert.deepEqual(production.releases[0].versionCodes, ['49'])
    assert.equal(production.releases[0].releaseNotes[0].text, 'Quiet calls')
    for (const write of writes.slice(1))
      assert.deepEqual(JSON.parse(write.body).releases, [
        { status: 'completed', versionCodes: [] },
      ])
    const commits = calls.filter((call) => call.path.includes(':commit'))
    assert.equal(commits.length, 1)
    assert.ok(calls.indexOf(writes.at(-1)!) < calls.indexOf(commits[0]))
  })

  it('production-only upload retires active testing tracks while keeping production as the sole destination', async () => {
    const { calls, code, stdout } = await runPublish(
      [
        '--aab',
        '{aab}',
        '--version-name',
        '0.25.0',
        '--tracks',
        'production',
        '--production-only',
      ],
      {
        existingTracks: [
          { track: 'production', releases: [{ versionCodes: ['40'] }] },
          { track: 'old-closed-test', releases: [{ versionCodes: ['39'] }] },
        ],
      },
    )
    assert.equal(code, 0, stdout)
    assert.equal(
      calls.filter((call) => call.path.includes('/bundles')).length,
      1,
    )
    const writes = calls.filter((call) => call.method === 'PUT')
    assert.deepEqual(
      writes.map((call) => call.path.split('/tracks/')[1]),
      ['production', 'old-closed-test'],
    )
    assert.deepEqual(JSON.parse(writes[1].body).releases, [
      { status: 'completed', versionCodes: [] },
    ])
    assert.equal(
      calls.filter((call) => call.path.includes(':commit')).length,
      1,
    )
  })

  it('a testing-track retirement failure never commits a partial production transition', async () => {
    const { calls, code, stderr } = await runPublish(
      [
        '--promote',
        '--version-code',
        '49',
        '--tracks',
        'production',
        '--production-only',
      ],
      {
        existingTracks: [
          { track: 'alpha', releases: [{ versionCodes: ['49'] }] },
        ],
        trackWriteFails: 'FAILED_PRECONDITION',
        trackWriteFailsOn: 'alpha',
      },
    )
    assert.equal(code, 1)
    assert.match(stderr, /tracks\/alpha failed/)
    assert.ok(
      calls.some(
        (call) =>
          call.method === 'PUT' && call.path.endsWith('/tracks/production'),
      ),
    )
    assert.equal(
      calls.filter((call) => call.path.includes(':commit')).length,
      0,
    )
  })

  it('production-only rejects a testing destination before authenticating or writing', async () => {
    const { calls, code, stderr } = await runPublish([
      '--promote',
      '--version-code',
      '49',
      '--tracks',
      'alpha',
      '--production-only',
    ])
    assert.equal(code, 1)
    assert.match(stderr, /requires --tracks production/)
    assert.equal(calls.length, 0)
  })

  it('--promote with --rollout starts a staged release instead of a full one', async () => {
    const { calls, code, stdout } = await runPublish(
      [
        '--promote',
        '--version-code',
        '45',
        '--tracks',
        'production',
        '--rollout',
        '0.2',
      ],
      {
        existingTracks: [
          {
            track: 'alpha',
            releases: [{ name: '0.21.1', versionCodes: ['45'] }],
          },
        ],
      },
    )
    assert.equal(code, 0, stdout)
    const body = JSON.parse(
      calls.find(
        (c) => c.method === 'PUT' && c.path.includes('/tracks/production'),
      )!.body,
    )
    assert.equal(body.releases[0].status, 'inProgress')
    assert.equal(body.releases[0].userFraction, 0.2)
  })

  it('--promote refuses a versionCode that is not on Play, leaving no edit behind', async () => {
    const { calls, code, stderr } = await runPublish(
      ['--promote', '--version-code', '99', '--tracks', 'production'],
      {
        existingTracks: [
          { track: 'alpha', releases: [{ versionCodes: ['45'] }] },
        ],
      },
    )
    assert.equal(code, 1)
    assert.match(stderr, /not on any track/)
    assert.equal(calls.filter((c) => c.method === 'PUT').length, 0)
    assert.ok(
      calls.some(
        (c) => c.method === 'DELETE' && c.path.includes('/edits/edit-1'),
      ),
    )
  })

  it('--set-notes rewrites every named track and uploads nothing', async () => {
    const { calls, code, stdout } = await runPublish(
      [
        '--set-notes',
        '--version-code',
        '46',
        '--tracks',
        'internal,alpha',
        '--notes',
        '{notes}',
      ],
      {
        existingTracks: [
          {
            track: 'internal',
            releases: [
              { name: '0.22.0', versionCodes: ['46'], status: 'completed' },
            ],
          },
          {
            track: 'alpha',
            releases: [
              { name: '0.22.0', versionCodes: ['46'], status: 'completed' },
            ],
          },
        ],
      },
    )
    assert.equal(code, 0, stdout)
    assert.equal(calls.filter((c) => c.path.includes('/bundles')).length, 0)

    const puts = calls.filter(
      (c) => c.method === 'PUT' && c.path.includes('/tracks/'),
    )
    assert.equal(puts.length, 2, 'one write per track')
    for (const put of puts) {
      const body = JSON.parse(put.body)
      assert.deepEqual(body.releases[0].versionCodes, ['46'])
      assert.equal(
        body.releases[0].name,
        '0.22.0',
        'the release name is left alone',
      )
      assert.match(
        body.releases[0].releaseNotes[0].text,
        /Alarms survive a reboot/,
      )
    }
    assert.ok(calls.some((c) => c.path.includes(':commit')))
  })

  it('--set-notes writes nothing when one named track lacks that build', async () => {
    // Resolved up front on purpose: a partial rewrite would leave two tracks
    // disagreeing about what the same versionCode changed.
    const { calls, code, stderr } = await runPublish(
      [
        '--set-notes',
        '--version-code',
        '46',
        '--tracks',
        'internal,alpha',
        '--notes',
        '{notes}',
      ],
      {
        existingTracks: [
          {
            track: 'internal',
            releases: [{ name: '0.22.0', versionCodes: ['46'] }],
          },
        ],
      },
    )
    assert.equal(code, 1)
    assert.match(stderr, /not on 'alpha'/)
    assert.equal(calls.filter((c) => c.method === 'PUT').length, 0)
    assert.equal(calls.filter((c) => c.path.includes(':commit')).length, 0)
  })

  it("--promote turns Play's bare precondition refusal into the actual checklist", async () => {
    const { calls, code, stderr } = await runPublish(
      ['--promote', '--version-code', '45', '--tracks', 'production'],
      {
        existingTracks: [
          {
            track: 'alpha',
            releases: [{ name: '0.21.1', versionCodes: ['45'] }],
          },
        ],
        trackWriteFails: 'FAILED_PRECONDITION',
      },
    )
    assert.equal(code, 1)
    assert.match(stderr, /12 testers/)
    assert.match(stderr, /the track is untouched/)
    // The refused edit is dropped rather than left dangling, and never committed.
    assert.ok(
      calls.some(
        (c) => c.method === 'DELETE' && c.path.includes('/edits/edit-1'),
      ),
    )
    assert.equal(calls.filter((c) => c.path.includes(':commit')).length, 0)
  })

  it('--promote refuses to move a track backwards', async () => {
    const { calls, code, stderr } = await runPublish(
      ['--promote', '--version-code', '45', '--tracks', 'production'],
      {
        existingTracks: [
          { track: 'alpha', releases: [{ versionCodes: ['45'] }] },
          { track: 'production', releases: [{ versionCodes: ['46'] }] },
        ],
      },
    )
    assert.equal(code, 1)
    assert.match(stderr, /would move it backwards/)
    assert.equal(calls.filter((c) => c.method === 'PUT').length, 0)
  })

  it('--listing patches only the descriptions, then commits', async () => {
    const { calls, code, stdout } = await runPublish([
      '--listing',
      '{listing}',
      '--no-screenshots',
    ])
    assert.equal(code, 0, `expected success, stdout:\n${stdout}`)

    const patches = calls.filter(
      (c) => c.method === 'PATCH' && c.path.includes('/listings/'),
    )
    assert.equal(patches.length, 1, 'exactly one listing write')
    assert.ok(patches[0].path.endsWith('/listings/en-US'))

    const payload = JSON.parse(patches[0].body)
    assert.equal(
      payload.shortDescription,
      'Reminders that nag until you confirm them done.',
    )
    assert.equal(
      payload.fullDescription,
      'Every other reminder app lets you swipe away and forget.',
    )
    // PATCH, and only these fields: the same resource holds the app title and
    // the promo video, and naming them here would be the way to wipe them.
    assert.deepEqual(Object.keys(payload).sort(), [
      'fullDescription',
      'language',
      'shortDescription',
    ])

    assert.equal(calls.filter((c) => c.path.includes(':commit')).length, 1)
    assert.equal(
      calls.filter((c) => c.path.includes('/bundles')).length,
      0,
      'no bundle touched',
    )
  })

  it('--listing --check writes nothing and leaves no edit behind', async () => {
    const { calls, code, stdout } = await runPublish([
      '--listing',
      '{listing}',
      '--check',
      '--no-screenshots',
    ])
    assert.equal(code, 0, stdout)
    assert.equal(calls.filter((c) => c.method === 'PATCH').length, 0)
    assert.equal(calls.filter((c) => c.path.includes(':commit')).length, 0)
    assert.ok(
      calls.some(
        (c) => c.method === 'DELETE' && c.path.includes('/edits/edit-1'),
      ),
    )
    // It still reports what a push would change.
    assert.match(stdout, /shortDescription: CHANGED/)
  })

  it('--listing replaces the whole screenshot set inside one edit', async () => {
    const { writeFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const dir = makeTempDir('play-shots-')
    // Named out of order on disk to prove the upload is sorted, not readdir order:
    // Play shows screenshots in upload order and the numbering is the intent.
    for (const name of ['02-b.png', '00-a.png', '01-c.png']) {
      writeFileSync(join(dir, name), fakePng(1080, 1920))
    }
    const { calls, code, stdout } = await runPublish([
      '--listing',
      '{listing}',
      '--screenshots',
      dir,
    ])
    assert.equal(code, 0, `expected success, stdout:\n${stdout}`)

    const deletes = calls.filter(
      (c) => c.method === 'DELETE' && c.path.includes('phoneScreenshots'),
    )
    const uploads = calls.filter(
      (c) => c.method === 'POST' && c.path.includes('phoneScreenshots'),
    )
    assert.equal(deletes.length, 1, 'the old set is cleared exactly once')
    assert.equal(uploads.length, 3, 'every local screenshot is uploaded')

    const commit = calls.findIndex((c) => c.path.includes(':commit'))
    assert.ok(
      calls.indexOf(uploads[2]) < commit,
      'uploads land inside the edit, before the commit',
    )
    assert.ok(
      calls.indexOf(deletes[0]) < calls.indexOf(uploads[0]),
      'clear before upload',
    )
    // The descriptions still go up in the same edit.
    assert.equal(
      calls.filter((c) => c.method === 'PATCH' && c.path.includes('/listings/'))
        .length,
      1,
    )
  })

  it('--no-screenshots leaves the images on Play alone', async () => {
    const { calls, code } = await runPublish([
      '--listing',
      '{listing}',
      '--no-screenshots',
    ])
    assert.equal(code, 0)
    assert.equal(
      calls.filter((c) => c.path.includes('phoneScreenshots')).length,
      0,
    )
  })

  it('--listing refuses an over-limit description before opening an edit', async () => {
    const { writeFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const bad = join(makeTempDir('play-listing-'), 'listings.json')
    writeFileSync(
      bad,
      JSON.stringify({
        schemaVersion: 1,
        locales: {
          'en-US': {
            shortDescription: 'ok',
            fullDescription: 'x'.repeat(4001),
          },
        },
      }),
    )
    const { calls, code, stderr } = await runPublish([
      '--listing',
      bad,
      '--no-screenshots',
    ])
    assert.equal(code, 1)
    assert.match(stderr, /fullDescription is 4001 characters/)
    // Nothing reached Play — not even an edit that would linger uncommitted.
    assert.equal(calls.filter((c) => c.path.includes('/edits')).length, 0)
  })
  it('--listing-json sends all nine text translations without images or app details', async () => {
    const path = new URL(
      '../../../store-assets/play/listings.json',
      import.meta.url,
    ).pathname
    const { calls, code, stderr } = await runPublish(['--listing-json', path])
    assert.equal(code, 0, stderr)
    const writes = calls.filter((call) =>
      ['PUT', 'PATCH'].includes(call.method),
    )
    assert.equal(writes.length, 9)
    assert.equal(writes[0].method, 'PATCH')
    assert.equal(writes[1].method, 'PUT')
    assert.equal(JSON.parse(writes[1].body).language, 'en-CA')
    assert.ok(
      calls.every(
        (call) =>
          !/phoneScreenshots|details|countryavailability/.test(call.path),
      ),
    )
    assert.equal(
      calls.filter((call) => call.path.includes(':commit')).length,
      1,
    )
  })

  /**
   * A throwaway store-assets folder: a manifest with eight per-locale Play entries and a
   * valid 1080 x 1920 PNG header for each locale in `locales`, so the image tests do not
   * depend on which locales have been captured in the real repo.
   */
  function localizedImageFixture(
    locales = ['en-US', 'es-ES', 'fr-FR', 'de-DE', 'zh-CN', 'pt-BR', 'ja-JP'],
  ): string {
    const root = makeTempDir('play-images-')
    const play = Array.from({ length: 8 }, (_, index) => ({
      file: `play/{locale}/0${index}-shot.png`,
    }))
    writeFile(joinPath(root, 'manifest.json'), JSON.stringify({ play }))
    for (const locale of locales) {
      mkdirSync(joinPath(root, 'play', locale), { recursive: true })
      for (let index = 0; index < 8; index += 1) {
        writeFile(
          joinPath(root, 'play', locale, `0${index}-shot.png`),
          fakePng(1080, 1920),
        )
      }
    }
    return joinPath(root, 'manifest.json')
  }

  it("--listing-json --images gives every language its own locale's set in the text edit", async () => {
    const path = new URL(
      '../../../store-assets/play/listings.json',
      import.meta.url,
    ).pathname
    const { calls, code, stderr, stdout } = await runPublish([
      '--listing-json',
      path,
      '--images',
      '--manifest',
      localizedImageFixture(),
    ])
    assert.equal(code, 0, stderr)

    const commit = calls.findIndex((call) => call.path.includes(':commit'))
    const lastText = calls.findLastIndex((call) =>
      ['PUT', 'PATCH'].includes(call.method),
    )
    const deletes = calls.filter(
      (call) =>
        call.method === 'DELETE' && call.path.endsWith('/phoneScreenshots'),
    )
    const uploads = calls.filter(
      (call) =>
        call.method === 'POST' && call.path.includes('phoneScreenshots'),
    )
    assert.equal(deletes.length, 9)
    assert.equal(uploads.length, 9 * 8)
    for (const language of PlayMetadata.languages) {
      assert.equal(
        uploads.filter((call) => call.path.includes(`/listings/${language}/`))
          .length,
        8,
        language,
      )
    }
    assert.ok(calls.indexOf(deletes[0]) > lastText, 'images after the text')
    assert.ok(calls.indexOf(uploads.at(-1)!) < commit, 'inside the one edit')
    assert.ok(
      calls.every((call) => !/icon|featureGraphic/.test(call.path)),
      'icon and feature graphic untouched',
    )
    assert.match(stdout, /ja-JP phoneScreenshots: 8 on Play after re-read/)
    assert.match(stdout, /and 9 localized phone screenshot sets committed/)
  })

  it('--listing-json --images --check reports the plan and writes nothing', async () => {
    const path = new URL(
      '../../../store-assets/play/listings.json',
      import.meta.url,
    ).pathname
    const { calls, code, stderr, stdout } = await runPublish([
      '--listing-json',
      path,
      '--images',
      '--manifest',
      localizedImageFixture(),
      '--check',
    ])
    assert.equal(code, 0, stderr)
    // Only en-US exists in the mock, so only its image set is read.
    assert.match(stdout, /en-US phoneScreenshots: 2 on Play -> 8/)
    assert.match(stdout, /ja-JP phoneScreenshots: new listing, 0 on Play -> 8/)
    assert.match(
      stdout,
      /ja-JP screenshots in order: play\/ja-JP\/00-shot\.png/,
    )
    assert.match(stdout, /fr-CA uses fr-FR's screenshots/)
    assert.ok(
      calls.every(
        (call) =>
          ['GET', 'POST'].includes(call.method) ||
          call.path.endsWith('/edits/edit-1'),
      ),
    )
    assert.equal(
      calls.filter(
        (call) => call.method === 'POST' && call.path.includes('/listings/'),
      ).length,
      0,
    )
    assert.equal(
      calls.filter((call) => call.path.includes(':commit')).length,
      0,
    )
  })

  it('--listing-json --images fails before any Play request when a locale has no captures', async () => {
    const path = new URL(
      '../../../store-assets/play/listings.json',
      import.meta.url,
    ).pathname
    const { calls, code, stderr } = await runPublish([
      '--listing-json',
      path,
      '--images',
      '--manifest',
      localizedImageFixture(['en-US', 'fr-FR']),
      '--check',
    ])
    assert.equal(code, 1)
    assert.match(
      stderr,
      /de-DE has no Play screenshot at play\/de-DE\/00-shot\.png/,
    )
    assert.equal(calls.length, 0)
  })

  it('--images without --listing-json fails before any Play request', async () => {
    const { calls, code, stderr } = await runPublish([
      '--listing',
      '{listing}',
      '--images',
      '--no-screenshots',
    ])
    assert.equal(code, 1)
    assert.match(stderr, /--images needs --listing-json/)
    assert.equal(calls.length, 0)
  })

  it('--localized-notes reaches production upload and existing-release rewrite with nine languages', async () => {
    const path = localizedNotesFile()
    for (const mode of ['upload', 'rewrite']) {
      const args =
        mode === 'upload'
          ? [
              '--aab',
              '{aab}',
              '--tracks',
              'production',
              '--version-name',
              '0.29.0',
              '--localized-notes',
              path,
            ]
          : [
              '--set-notes',
              '--version-code',
              '53',
              '--tracks',
              'production',
              '--version-name',
              '0.29.0',
              '--localized-notes',
              path,
            ]
      const { calls, code, stderr } = await runPublish(args, {
        existingTracks: [
          {
            track: 'production',
            releases: [
              { versionCodes: ['53'], status: 'inProgress', userFraction: 0.2 },
            ],
          },
        ],
      })
      assert.equal(code, 0, stderr)
      const write = calls.find(
        (call) =>
          call.method === 'PUT' && call.path.endsWith('/tracks/production'),
      )!
      const release = JSON.parse(write.body).releases[0]
      assert.equal(release.releaseNotes.length, 9)
      assert.ok(
        release.releaseNotes.some(
          (note: { language: string }) => note.language === 'zh-CN',
        ),
      )
      if (mode === 'rewrite') {
        assert.equal(release.userFraction, 0.2)
        assert.equal(release.status, 'inProgress')
      }
    }
  })

  it('mismatched localized release notes fail before OAuth or any Play request', async () => {
    const path = localizedNotesFile()
    const { calls, code, stderr } = await runPublish([
      '--aab',
      '{aab}',
      '--tracks',
      'production',
      '--version-name',
      '0.30.0',
      '--localized-notes',
      path,
    ])
    assert.equal(code, 1)
    assert.match(stderr, /versionName/)
    assert.equal(calls.length, 0)
  })
})
