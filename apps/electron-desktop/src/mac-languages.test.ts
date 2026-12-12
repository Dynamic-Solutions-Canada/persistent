/**
 * The App Store lists the languages a build declares, so the Mac package declares exactly the
 * ones Persistent is translated into (LOC-10), and the workflow checks the same set.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { catalogs } from '@persistent/shared'

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), 'utf8')

test('the Mac package declares every shipped translation and nothing else', () => {
  const { build } = JSON.parse(read('../package.json')) as {
    build: { mac: { electronLanguages: string[] } }
  }
  assert.deepEqual(
    [...build.mac.electronLanguages].sort(),
    Object.keys(catalogs).sort(),
  )
})

test('the Mac App Store workflow expects the same languages', () => {
  const expected = /"\$languages" != "([^"]+) "/.exec(
    read('../../../.github/workflows/mac-app-store.yml'),
  )?.[1]
  assert.ok(expected)
  // Electron names a folder by language alone unless it ships several regions of it.
  const languages = expected.split(' ').map((name) => name.split('_')[0])
  assert.deepEqual(
    languages.sort(),
    Object.keys(catalogs)
      .map((locale) => locale.split('-')[0])
      .sort(),
  )
})
