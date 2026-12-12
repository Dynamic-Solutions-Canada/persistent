/**
 * Checks the App Store listing source (`store-assets/apple/`) before anyone copies it to
 * App Store Connect: field limits (LIST-5), no other platform named (PROMO-10), and one
 * image per manifest entry at a size the Mac App Store takes.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { inspectStorePng } from './store-image.ts'

/** App Store Connect's limits: characters, except keywords, which it counts in bytes. */
const LIMITS = {
  title: 30,
  subtitle: 30,
  promotionalText: 170,
  fullDescription: 4000,
  keywords: 100,
} as const

const MAC_SIZES = ['1280x800', '1440x900', '2560x1600', '2880x1800']

/** The store takes at most this many screenshots for one kind of device. */
const MAX_SCREENSHOTS = 10

/**
 * App Review guideline 2.3.10: the listing may not name another platform or its store.
 * Windows is matched only as a name, because "windows" is also an ordinary word.
 */
const OTHER_PLATFORMS =
  /\b(?:[Aa]ndroid|ANDROID|Windows|WINDOWS|[Ll]inux|[Cc]hromebooks?|[Gg]oogle [Pp]lay|[Pp]lay [Ss]tore|Microsoft|APK)\b/

export type AppleListingRecord = Partial<Record<keyof typeof LIMITS, string>>

/** Every problem in one locale's text, as readable lines; empty when it can be published. */
export function appleListingProblems(
  locale: string,
  record: AppleListingRecord,
): string[] {
  const problems: string[] = []
  for (const [field, limit] of Object.entries(LIMITS) as Array<
    [keyof typeof LIMITS, number]
  >) {
    const text = record[field]?.trim() ?? ''
    if (!text) problems.push(`${locale}: ${field} is missing`)
    // Keywords are counted in bytes, so a Chinese or Japanese character costs three.
    const [length, unit] =
      field === 'keywords'
        ? [Buffer.byteLength(text), 'bytes']
        : [text.length, 'characters']
    if (length > limit)
      problems.push(
        `${locale}: ${field} is ${length} ${unit}; the limit is ${limit}`,
      )
    const named = OTHER_PLATFORMS.exec(text)
    if (named)
      problems.push(`${locale}: ${field} names another platform (${named[0]})`)
  }
  if (/,\s|\s,/.test(record.keywords ?? ''))
    problems.push(
      `${locale}: keywords have a space beside a comma, which counts toward the limit`,
    )
  return problems
}

/** Check the committed listing and its images under `root`, throwing with every problem found. */
export function checkAppleListing(
  root: string,
  shots: Array<{ file: string }>,
): void {
  const { locales } = JSON.parse(
    readFileSync(join(root, 'apple/listings.json'), 'utf8'),
  ) as { locales: Record<string, AppleListingRecord> }
  const problems: string[] = []
  // Without these, an emptied listing would pass because there was nothing to check.
  if (!locales['en-US']) problems.push('listings.json has no en-US text')
  if (shots.length < 1 || shots.length > MAX_SCREENSHOTS)
    problems.push(
      `the manifest lists ${shots.length} screenshots; the store takes 1 to ${MAX_SCREENSHOTS}`,
    )
  for (const [locale, record] of Object.entries(locales)) {
    problems.push(...appleListingProblems(locale, record))
    for (const shot of shots) {
      const file = shot.file.replace('{locale}', locale)
      if (!existsSync(join(root, file))) {
        problems.push(`${file} is missing`)
        continue
      }
      const { width, height } = inspectStorePng(readFileSync(join(root, file)))
      if (!MAC_SIZES.includes(`${width}x${height}`))
        problems.push(`${file} is ${width}x${height}, not a Mac App Store size`)
    }
    const named = shots.map((shot) => shot.file.replace('{locale}', locale))
    const folder = `apple/screenshots/mac/${locale}`
    if (existsSync(join(root, folder)))
      for (const name of readdirSync(join(root, folder)))
        if (name.endsWith('.png') && !named.includes(`${folder}/${name}`))
          problems.push(`${folder}/${name} is not in the manifest`)
  }
  if (problems.length) throw new Error(`apple: ${problems.join('; ')}`)
}
