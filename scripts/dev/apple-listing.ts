/**
 * Checks the App Store listing source (`store-assets/apple/`) before anyone copies it to
 * App Store Connect: field limits (LIST-5), no other platform named (PROMO-10), and one
 * image per manifest entry at a size the Mac App Store takes.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { inspectStorePng } from './store-image.ts'

/** App Store Connect's limits, in the characters it counts. */
const LIMITS = {
  title: 30,
  subtitle: 30,
  promotionalText: 170,
  fullDescription: 4000,
  keywords: 100,
} as const

const MAC_SIZES = ['1280x800', '1440x900', '2560x1600', '2880x1800']

/** App Review guideline 2.3.10: the listing may not name another platform or its store. */
const OTHER_PLATFORMS =
  /\b(android|windows|linux|google play|microsoft store|apk)\b/i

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
    if (text.length > limit)
      problems.push(
        `${locale}: ${field} is ${text.length} characters; the limit is ${limit}`,
      )
    const named = OTHER_PLATFORMS.exec(text)
    if (named)
      problems.push(`${locale}: ${field} names another platform (${named[0]})`)
  }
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
  }
  if (problems.length) throw new Error(`apple: ${problems.join('; ')}`)
}
