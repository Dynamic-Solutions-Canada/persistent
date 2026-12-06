/**
 * Draws the Home Assistant integration's brand images from the app-icon master (ASSET-11).
 *
 * Home Assistant (2026.3 and later) reads `custom_components/<domain>/brand/` and wants a square
 * icon at 256 px plus a 512 px `@2x`, as PNG with transparency. Persistent's app icon is a filled
 * rounded square, so it is drawn as it is; Home Assistant falls back to the icon wherever it wants
 * a logo. The viewBox is re-centred on the drawn bounds so any margin the master gains later is
 * trimmed rather than shipped.
 *
 * This is the second copy of printstream's `scripts/ha-brand/brand-images.mjs`; a third belongs in
 * devkit-icons as a Home Assistant target (KIT-7).
 *
 * Usage: node scripts/export/home-assistant-brand.mjs [--check]
 *   --check   fail when a committed image differs from what the master draws (part of check:icons)
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Resvg } from '@resvg/resvg-js'

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
)
const MASTER = path.join(repoRoot, 'assets/brand/icon.svg')
const BRAND_DIR = path.join(
  repoRoot,
  'integrations/home-assistant/custom_components/persistent/brand',
)

/** Each output and its edge length in pixels. */
const OUTPUTS = [
  { file: 'icon.png', size: 256 },
  { file: 'icon@2x.png', size: 512 },
]

/**
 * The master SVG with its viewBox replaced by the smallest square around the drawn mark.
 *
 * @param {string} svg The master's source.
 * @param {{ x: number, y: number, width: number, height: number }} bbox The mark's drawn bounds.
 */
function squareViewBox(svg, bbox) {
  const side = Math.max(bbox.width, bbox.height)
  const x = bbox.x - (side - bbox.width) / 2
  const y = bbox.y - (side - bbox.height) / 2
  const replaced = svg.replace(
    /viewBox="[^"]*"/,
    `viewBox="${x} ${y} ${side} ${side}"`,
  )
  if (replaced === svg)
    throw new Error('the icon master has no viewBox to replace')
  return replaced
}

/** Renders every output from the master. Returns `{ file, png }` pairs. */
function renderBrandImages(masterSvg) {
  const bbox = new Resvg(masterSvg).getBBox()
  if (!bbox) throw new Error('the icon master draws nothing')
  const trimmed = squareViewBox(masterSvg, bbox)
  return OUTPUTS.map(({ file, size }) => ({
    file,
    png: new Resvg(trimmed, {
      fitTo: { mode: 'width', value: size },
      background: 'rgba(0,0,0,0)',
    })
      .render()
      .asPng(),
  }))
}

/** Writes the images, or with `check` reports drift. Returns the process exit code. */
function main(check) {
  const images = renderBrandImages(readFileSync(MASTER, 'utf8'))
  const stale = []
  mkdirSync(BRAND_DIR, { recursive: true })
  for (const { file, png } of images) {
    const target = path.join(BRAND_DIR, file)
    const current = existsSync(target) ? readFileSync(target) : null
    if (current && Buffer.compare(current, png) === 0) continue
    if (check) stale.push(file)
    else writeFileSync(target, png)
  }
  if (stale.length > 0) {
    console.error(
      `Home Assistant brand images are stale (${stale.join(', ')}); run npm run icons:home-assistant.`,
    )
    return 1
  }
  console.log(
    check
      ? 'Home Assistant brand images match the master.'
      : `Wrote ${images.length} Home Assistant brand images.`,
  )
  return 0
}

process.exitCode = main(process.argv.includes('--check'))
