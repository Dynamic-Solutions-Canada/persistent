/** Bundle shared contracts with the host; only native runtime dependencies remain external. */
import { build } from 'esbuild'
import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { Resvg } from '@resvg/resvg-js'
await rm('dist', { recursive: true, force: true })
await mkdir('dist', { recursive: true })
for (const entry of [
  'main',
  'preload',
  'external-preload',
  'local-preload',
  'shell-preload',
  'install',
  'release-manifest',
]) {
  await build({
    entryPoints: [
      entry === 'install'
        ? 'scripts/install-cli.ts'
        : entry === 'release-manifest'
          ? 'scripts/release-manifest.ts'
          : `src/${entry}.ts`,
    ],
    outfile: `dist/${entry}.cjs`,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    external: ['electron', '@particle/dbus-next', 'ws', 'x11'],
  })
}
await copyFile('../../assets/generated/icon-512.png', 'resources/icon.png')
// The macOS app icon: the full-bleed brand art clipped to the system's rounded
// square, 824 px on a transparent 1024 px canvas as Apple's icon grid sets out.
// electron-builder turns it into the bundle's .icns.
const maskable = await readFile('../../assets/brand/icon-maskable.svg', 'utf8')
const art = maskable.replace(/<svg\b[^>]*>/, '').replace(/<\/svg>\s*$/, '')
const macIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <clipPath id="plate"><rect x="100" y="100" width="824" height="824" rx="185" /></clipPath>
  <g clip-path="url(#plate)">
    <svg x="100" y="100" width="824" height="824" viewBox="0 0 108 108">${art}</svg>
  </g>
</svg>`
await writeFile(
  'resources/mac-icon.png',
  new Resvg(macIcon, { fitTo: { mode: 'width', value: 1024 } })
    .render()
    .asPng(),
)
// electron-builder moves an extraResource out of ASAR. Keep a separate UI copy
// so local settings images and window icons still resolve inside the package.
await copyFile('../../assets/generated/icon-512.png', 'resources/app-icon.png')
await cp('../desktop/external/promo/Assets/PromotedApps', 'resources/promo', {
  recursive: true,
})
// A bundled fallback tone, independent of Android content URIs and the hosted page.
// Three short pulses followed by silence repeat without a renderer timer.
const rate = 22050
const samples = rate * 2
const wave = Buffer.alloc(44 + samples * 2)
wave.write('RIFF', 0)
wave.writeUInt32LE(wave.length - 8, 4)
wave.write('WAVEfmt ', 8)
wave.writeUInt32LE(16, 16)
wave.writeUInt16LE(1, 20)
wave.writeUInt16LE(1, 22)
wave.writeUInt32LE(rate, 24)
wave.writeUInt32LE(rate * 2, 28)
wave.writeUInt16LE(2, 32)
wave.writeUInt16LE(16, 34)
wave.write('data', 36)
wave.writeUInt32LE(samples * 2, 40)
for (let index = 0; index < samples; index++) {
  const seconds = index / rate
  const phase = seconds % 0.4
  const envelope =
    seconds < 1.2 && phase < 0.25 ? Math.sin((Math.PI * phase) / 0.25) : 0
  wave.writeInt16LE(
    Math.round(Math.sin(seconds * Math.PI * 2 * 880) * envelope * 9000),
    44 + index * 2,
  )
}
await writeFile('resources/alarm.wav', wave)
