/**
 * Lints, format-checks and tests the Home Assistant integration's Python (STYLE-9, TEST-4).
 *
 * Runs inside the image `integrations/home-assistant/tooling.Dockerfile` builds, so the host needs
 * Docker and no Python packages. The image is tagged with a hash of its inputs, so it is built once
 * and rebuilt only when they change. The folder is mounted read-only: this never rewrites source.
 *
 * Used by `npm run test:home-assistant`, a toolchain suite like `test:desktop` (not part of
 * `validate`, which stays toolchain-free), by its CI job, and by `export:home-assistant`, which
 * refuses to export when it fails (TEST-4). Exits non-zero on any failure.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
)
const INTEGRATION_DIR = path.join(repoRoot, 'integrations', 'home-assistant')
const DOCKERFILE = path.join(INTEGRATION_DIR, 'tooling.Dockerfile')
const REQUIREMENTS = path.join(INTEGRATION_DIR, 'requirements-dev.txt')

// Ruff and unittest on this small tree stay far below these; the caps only stop a runaway.
const BUILD_MEMORY = '2g'
const RUN_MEMORY = '1g'

/** Runs a command with inherited output and returns its exit status (null when it could not start). */
function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' })
  if (result.error) {
    console.error(
      `[home-assistant] could not run ${command}: ${result.error.message}`,
    )
    return null
  }
  return result.status
}

/** The image tag for the current tooling inputs; it changes whenever either input does. */
function imageTag() {
  const hash = createHash('sha256')
    .update(readFileSync(DOCKERFILE))
    .update('\0')
    .update(readFileSync(REQUIREMENTS))
    .digest('hex')
  return `persistent-ha-python:${hash.slice(0, 16)}`
}

/** Builds the tooling image unless this exact tag already exists. Returns false on failure. */
function ensureImage(tag) {
  const present = spawnSync('docker', ['image', 'inspect', tag], {
    stdio: 'ignore',
  })
  if (present.error) {
    console.error(
      `[home-assistant] Docker is required: ${present.error.message}`,
    )
    return false
  }
  if (present.status === 0) return true
  console.error(`[home-assistant] Building ${tag}`)
  return (
    run('docker', [
      'build',
      '--quiet',
      '--memory',
      BUILD_MEMORY,
      '-f',
      DOCKERFILE,
      '-t',
      tag,
      INTEGRATION_DIR,
    ]) === 0
  )
}

/** Runs ruff (lint and format check) and the unittest suite. Returns the exit code to use. */
export function checkHomeAssistantPython() {
  const tag = imageTag()
  if (!ensureImage(tag)) return 1

  // Run as the host user so caches land in the container's /tmp, never in the read-only mount.
  const user =
    typeof process.getuid === 'function'
      ? ['-u', `${process.getuid()}:${process.getgid()}`]
      : []
  const script = [
    'ruff check .',
    'ruff format --check .',
    'python -m unittest discover -s tests -t .',
  ].join(' && ')
  const status = run('docker', [
    'run',
    '--rm',
    '--memory',
    RUN_MEMORY,
    '--memory-swap',
    RUN_MEMORY,
    ...user,
    '-v',
    `${INTEGRATION_DIR}:/src:ro`,
    tag,
    'sh',
    '-c',
    script,
  ])
  return status ?? 1
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = checkHomeAssistantPython()
}
