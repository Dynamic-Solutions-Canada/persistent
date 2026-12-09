/**
 * The app's icons are embeddable by other sites (the Claude and ChatGPT
 * directories show them), `/favicon.ico` answers with the PNG icon, and every
 * other built file keeps helmet's same-origin resource policy.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'

const webDir = mkdtempSync(path.join(tmpdir(), 'persistent-web-'))
writeFileSync(path.join(webDir, 'index.html'), '<div id="root"></div>')
writeFileSync(path.join(webDir, 'icon-192.png'), 'png')
writeFileSync(path.join(webDir, 'icon.svg'), '<svg/>')
writeFileSync(path.join(webDir, 'app.js'), '')

process.env.DATABASE_URL ??= 'postgresql://localhost:5432/test'
process.env.WEB_DIST_DIR = webDir
const { createApp } = await import('./app.js')

test('icons are cross-origin, other files are not, and favicon.ico serves the icon', async () => {
  const server = createApp().listen(0)
  try {
    await new Promise<void>((resolve) => server.once('listening', resolve))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const policy = async (pathname: string) => {
      const response = await fetch(base + pathname)
      return {
        status: response.status,
        type: response.headers.get('content-type'),
        corp: response.headers.get('cross-origin-resource-policy'),
      }
    }

    assert.equal((await policy('/icon-192.png')).corp, 'cross-origin')
    assert.equal((await policy('/icon.svg')).corp, 'cross-origin')
    assert.equal((await policy('/app.js')).corp, 'same-origin')

    const favicon = await policy('/favicon.ico')
    assert.equal(favicon.status, 200)
    assert.equal(favicon.corp, 'cross-origin')
    assert.match(favicon.type ?? '', /^image\/png/)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
