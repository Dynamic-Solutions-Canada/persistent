/**
 * What devkit cannot derive about this repo: its ports, migration table, local configuration, and
 * the environment its dev servers read. Shared checkout naming, databases, proxying, and baseline
 * mechanics live in @dynamic-solutions-canada/devkit.
 *
 * Counterpart: `scripts/dev/run-dev.mjs`, the only caller of `preflight()`.
 */
/** Fixed listeners inside every checkout container; Compose receives these through `env()`. */
export const DEV_PORTS = Object.freeze({
  api: '4000',
  web: '5173',
})

export default {
  /**
   * The generated deploy (`npm run deploy:prod`): dump and verify the database, fast-forward the
   * server checkout and its submodules (the web build imports the promo catalog), wait for both
   * services to be healthy, and install nginx.server.conf as conf.d/persistent.conf. The image's
   * version label comes from the root package.json, which the release skill keeps equal to
   * apps/web's.
   */
  deploy: {
    databaseService: 'db',
    composeFiles: ['compose.server.yml'],
    backupsKept: 10,
    site: { source: 'nginx.server.conf', name: 'persistent.conf' },
    submodules: true,
  },

  // Private worktree volumes removed by archive; shared caches remain.
  cleanup: { volumes: ['{project}_android-home'] },

  /** Web is first because the proxy routes to the first port in each checkout's derived block. */
  ports: ['web'],

  /** Pin the PostgreSQL server version this project expects. */
  database: { engine: 'postgres', version: '16.13-bookworm' },

  /** Prisma migration history lets doctor and baseline refresh compare schema state. */
  migrationsTable: '_prisma_migrations',

  /**
   * Third-party notices (HYG-3) for what ships to users: the web bundle, which every native host
   * also shows, and the Linux AppImage's own Node dependencies (it bundles @persistent/shared, so
   * that workspace's dependencies are listed too). The API image is not here: it runs only on our
   * server and is never distributed. Windows and Android notices come from their own toolchains.
   * Neither file is committed: the web workspace's `prebuild` and `predev` write the first
   * (`npm run notices:web`) and the Electron package's `build` writes the second
   * (`npm run notices:electron`), so each build lists exactly what it installed.
   */
  notices: [
    {
      title: 'Persistent web app',
      packages: ['apps/web', 'packages/shared'],
      output: 'apps/web/public/THIRD-PARTY-NOTICES.txt',
    },
    {
      title: 'Persistent for Linux (AppImage) and macOS',
      packages: ['apps/electron-desktop', 'packages/shared'],
      output: 'apps/electron-desktop/THIRD-PARTY-NOTICES.txt',
    },
  ],

  /** Persistent has no checkout-local runtime files that need to travel with a database snapshot. */
  baselinePaths: [],

  /** A linked worktree needs the primary checkout's ignored local configuration on first start. */
  worktreeFiles: ['.env'],

  /** Replace a worktree's shared dependency link with a runtime-matched local install. */
  install: {
    command: ['npm', 'ci'],
    inputs: ['package.json', 'package-lock.json', '.nvmrc'],
    output: 'node_modules',
  },

  /**
   * devkit-test skips the generated Capacitor native projects, which hold no node tests and are
   * large enough to slow the walk.
   */
  test: { ignore: ['apps/mobile/android', 'apps/mobile/ios'] },

  /** Probe API readiness before opening the proxied UI when --open is requested. */
  browser: { path: '/', healthPath: '/api/health' },

  /**
   * CLIENT_ORIGIN is the proxied origin the browser uses, which also makes its hostname the
   * WebAuthn relying-party id. Devkit itself supplies the host bind and allowed-host values.
   */
  env: ({ url, urls = [url] }) => ({
    // Local sign-in always shows the code, even when .env has email credentials.
    DEMO_MODE: 'true',
    API_PORT: DEV_PORTS.api,
    CLIENT_ORIGIN: urls.join(','),
    VITE_DEV_PORT: DEV_PORTS.web,
    VITE_API_PORT: DEV_PORTS.api,
  }),
}
