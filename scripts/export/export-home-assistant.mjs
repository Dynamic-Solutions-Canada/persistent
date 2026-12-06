/**
 * Exports the Home Assistant integration as the public HACS repository snapshot (LAYOUT-5,
 * DIST-11, REL-10): the contents of `integrations/home-assistant/` at the repo root, minus the
 * monorepo-only development files, plus this repo's LICENSE and the public-repo-only files in
 * `scripts/export/home-assistant-repo/`. The snapshot keeps its own git history, and each commit
 * records the source revision it came from.
 *
 * Guards, all checked before the target is touched:
 * - the integration's ruff and unittest checks pass (TEST-4);
 * - a version bump has its release notes (`integrations/home-assistant/release-notes/`);
 * - shipped files never change without a version bump, because HACS installs from the public
 *   repo's `v<version>` release, which its release workflow cuts from the manifest version.
 *
 * Usage: node scripts/export/export-home-assistant.mjs [--target <dir>]
 *   Default target: .artifacts/exports/persistent-home-assistant (git-ignored). The target must
 *   be a clone of the public repo; this commits there and prints the push command.
 */
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkHomeAssistantPython } from '../dev/home-assistant-check.mjs'

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
)
const SOURCE = 'integrations/home-assistant/'
const MANIFEST = 'custom_components/persistent/manifest.json'
const NOTES_DIR = 'release-notes'

/** Monorepo-only files: Python tooling and tests (TEST-4) and agent guidance. */
const MONOREPO_ONLY = new Set([
  'AGENTS.md',
  'pyproject.toml',
  'requirements-dev.txt',
  'tooling.Dockerfile',
])
const MONOREPO_ONLY_PREFIXES = ['tests/']

/** Files only the public repo carries (HYG-6, HYG-7, HYG-9), and where they land. */
const REPO_ONLY = [
  ['scripts/export/home-assistant-repo/.gitattributes', '.gitattributes'],
  ['scripts/export/home-assistant-repo/.gitignore', '.gitignore'],
  [
    'scripts/export/home-assistant-repo/.github/SECURITY.md',
    '.github/SECURITY.md',
  ],
  [
    'scripts/export/home-assistant-repo/.github/ISSUE_TEMPLATE/bug_report.md',
    '.github/ISSUE_TEMPLATE/bug_report.md',
  ],
  ['LICENSE', 'LICENSE'],
]

/** Runs git and returns its trimmed output. */
function git(args, cwd = repoRoot) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

/** The manifest version in a tree, or null when the file is absent or unreadable. */
function manifestVersion(root) {
  try {
    return (
      JSON.parse(readFileSync(path.join(root, MANIFEST), 'utf8')).version ??
      null
    )
  } catch {
    return null
  }
}

/** What is wrong with one version's notes, or null when they can be published (REL-6). */
export function releaseNotesProblem(text, version) {
  const file = `${SOURCE}${NOTES_DIR}/${version}.md`
  if (text === null) return `add ${file} with the approved user-facing notes`
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  if (
    !/^Works with Persistent \d+\.\d+\.\d+ or later\.$/.test(lines[0] ?? '')
  ) {
    return `${file} must open with "Works with Persistent X.Y.Z or later."`
  }
  if (lines.some((line) => line.startsWith('#')))
    return `${file} must not carry a heading`
  if (lines.some((line) => /ai disclosure/i.test(line)))
    return `${file} must not carry the disclosure line (CI appends it)`
  if (!lines.some((line) => line.startsWith('- ')))
    return `${file} has no bullets`
  return null
}

/** Whether a tracked integration file (relative to the integration folder) ships. */
function ships(relative) {
  if (MONOREPO_ONLY.has(relative)) return false
  return !MONOREPO_ONLY_PREFIXES.some((prefix) => relative.startsWith(prefix))
}

/** Replaces everything in the target except its `.git` with the snapshot. */
export function writeSnapshot(target) {
  for (const entry of readdirSync(target)) {
    if (entry !== '.git')
      rmSync(path.join(target, entry), { recursive: true, force: true })
  }
  const tracked = git(['ls-files', SOURCE]).split('\n').filter(Boolean)
  for (const file of tracked) {
    const relative = file.slice(SOURCE.length)
    if (!ships(relative)) continue
    mkdirSync(path.dirname(path.join(target, relative)), { recursive: true })
    cpSync(path.join(repoRoot, file), path.join(target, relative))
  }
  for (const [source, destination] of REPO_ONLY) {
    mkdirSync(path.dirname(path.join(target, destination)), { recursive: true })
    cpSync(path.join(repoRoot, source), path.join(target, destination))
  }
}

function main() {
  const targetFlag = process.argv.indexOf('--target')
  const target = path.resolve(
    targetFlag > 0
      ? process.argv[targetFlag + 1]
      : path.join(repoRoot, '.artifacts/exports/persistent-home-assistant'),
  )
  if (!existsSync(path.join(target, '.git'))) {
    console.error(
      `${target} is not a git clone of the public repo. Clone it there first.`,
    )
    return 1
  }

  // The snapshot must name a real source revision, so the integration has to be committed.
  if (git(['status', '--porcelain', '--', SOURCE]) !== '') {
    console.error(`${SOURCE} has uncommitted changes; commit them first.`)
    return 1
  }
  const source = git(['rev-parse', 'HEAD'])

  // Never publish an integration whose lint or tests fail.
  console.log(
    "Checking the integration's Python (ruff and unittest) before exporting.",
  )
  if (checkHomeAssistantPython() !== 0) {
    console.error(
      'The Home Assistant integration failed its Python checks; nothing was exported.',
    )
    return 1
  }

  // A new version needs its notes, because the public release body is that file.
  const previous = manifestVersion(target)
  const next = manifestVersion(path.join(repoRoot, SOURCE))
  if (!next) {
    console.error(`${SOURCE}${MANIFEST} has no version.`)
    return 1
  }
  if (next !== previous) {
    const notes = path.join(repoRoot, SOURCE, NOTES_DIR, `${next}.md`)
    const problem = releaseNotesProblem(
      existsSync(notes) ? readFileSync(notes, 'utf8') : null,
      next,
    )
    if (problem) {
      console.error(`Cannot export version ${next}: ${problem}.`)
      return 1
    }
  }

  writeSnapshot(target)
  git(['add', '-A'], target)
  const changed = git(['status', '--porcelain'], target) !== ''
  if (!changed) {
    console.log('The public repo already matches; nothing to export.')
    return 0
  }

  // A change that keeps the published version would never reach HACS users.
  if (previous && previous === next) {
    git(['reset', '--hard', 'HEAD'], target)
    git(['clean', '-fd'], target)
    console.error(
      `The integration changed but its version is still ${next}, already released. Bump "version" in ${SOURCE}${MANIFEST}.`,
    )
    return 1
  }

  git(
    [
      'commit',
      '-q',
      '-m',
      `Persistent for Home Assistant ${next}`,
      '-m',
      `Source-Revision: ${source}`,
    ],
    target,
  )
  console.log(
    `Committed ${next}. Publish with: git -C ${target} push origin main`,
  )
  return 0
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main()
}
