/**
 * Build step: render the privacy policy and terms of service to plain HTML, so
 * they can be read without running the app's JavaScript.
 *
 * Directories that list Persistent (the ChatGPT plugin directory, Google Play,
 * Google Connected Apps) fetch these URLs with crawlers that do not run scripts,
 * and saw only the empty app shell. The pages are rendered from the same React
 * components the app shows (scripts/legalPagesEntry.tsx) into copies of the built
 * `index.html`, written to `dist/legal/<name>.html`; the API serves that file for a
 * direct visit (apps/api/src/app.ts), and the app then loads over it as usual.
 *
 * The entry is first bundled with Vite in SSR mode, with every dependency bundled,
 * because the UI library ships CommonJS entry points that Node alone imports with
 * broken default exports.
 *
 * Run after `vite build`: `tsx scripts/renderLegalPages.ts`.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'vite'

/** The public legal pages, by the file name the API serves them under. */
const PAGES = ['privacy', 'terms'] as const
const ROOT_ELEMENT = '<div id="root"></div>'

const webRoot = fileURLToPath(new URL('..', import.meta.url))
const dist = new URL('../dist/', import.meta.url)
const bundleDir = new URL('../dist-legal-ssr/', import.meta.url)

const shell = readFileSync(new URL('index.html', dist), 'utf8')
if (!shell.includes(ROOT_ELEMENT)) {
  throw new Error(`dist/index.html has no ${ROOT_ELEMENT} to render into.`)
}

// 1. Bundle the render entry, dependencies included, into one ESM file.
await build({
  root: webRoot,
  configFile: false,
  logLevel: 'error',
  ssr: { noExternal: true },
  build: {
    ssr: 'scripts/legalPagesEntry.tsx',
    outDir: fileURLToPath(bundleDir),
    emptyOutDir: true,
    rollupOptions: { output: { entryFileNames: 'legal-pages.mjs' } },
  },
})

// 2. Render each page into a copy of the app shell.
try {
  const bundle = (await import(
    pathToFileURL(fileURLToPath(new URL('legal-pages.mjs', bundleDir))).href
  )) as { renderLegalPages: () => Record<(typeof PAGES)[number], string> }
  const rendered = bundle.renderLegalPages()

  mkdirSync(new URL('legal/', dist), { recursive: true })
  for (const name of PAGES) {
    // The title stays the app's: nothing in the app sets document.title, so a
    // page-specific one would outlive navigation away from the legal page.
    const html = shell.replace(
      ROOT_ELEMENT,
      `<div id="root">${rendered[name]}</div>`,
    )
    writeFileSync(new URL(`legal/${name}.html`, dist), html)
    console.log(`Rendered dist/legal/${name}.html`)
  }
} finally {
  rmSync(bundleDir, { recursive: true, force: true })
}
