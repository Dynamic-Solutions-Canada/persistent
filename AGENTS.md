# Persistent: Agent Instructions

Persistent is a reminder app whose defining feature is persistence: a reminder nags (a notification that won't dismiss, re-fires after dismissal, an optional repeating alarm sound) until the user explicitly confirms completion, with optional escalation of ignored reminders to the user's other devices and an email contact. It is a hosted web service with public sign-ups, plus a native Android client (Google Play and GitHub) where the hard alarm guarantees live, and Windows (Microsoft Store) and Linux (AppImage) tray hosts of the same web UI. devkit provides the development environment.

## Standards

This repo follows the shared standards at https://github.com/Dynamic-Solutions-Canada/app-standards. Read the index for this stack, https://github.com/Dynamic-Solutions-Canada/app-standards/blob/main/stacks/web.md, then the topic file for the area you are changing. `apps/desktop/AGENTS.md`, `apps/mobile/AGENTS.md` and `apps/electron-desktop/AGENTS.md` name the Windows, Android and Apple stack indexes for those hosts. Where this file differs from the standards, this file wins and says why.

## Architecture

- `apps/api` owns auth, reminder CRUD, the scheduling and escalation engine, push delivery, and a per-user WebSocket at `/ws`.
- `apps/web` is the React PWA. It manages reminders and deliberately sends no notifications. Every native host shows it.
- `apps/mobile` is the Capacitor (Android) wrapper of the built web app plus a custom native alarm plugin: the real persistence guarantee. See `docs/alarm-architecture.md`.
- `apps/desktop` is the WinUI 3 (C#) Windows tray app showing the hosted PWA in a WebView2 flyout, with optional session-bound notifications built from the server-computed alarm projection, so it duplicates no reminder rules. See `docs/desktop-architecture.md`.
- `apps/electron-desktop` is the Electron tray host of the same UI and alarm projection: shipped on Linux as an x64 and ARM64 AppImage, and on macOS through the Mac App Store as a sandboxed menu-bar app (first submitted December 2026) (`.github/workflows/mac-app-store.yml`). See `docs/linux-desktop-architecture.md`.
- `apps/api` also serves AI assistants: an OAuth 2.1 server and a remote MCP endpoint at `/mcp` whose tools reuse the routes' reminder operations, packaged for Claude Code in `.claude-plugin/` and `integrations/claude-plugin/`. See `docs/agent-access-architecture.md`.
- `packages/shared` is the single source of truth for request and response shapes; never duplicate them elsewhere.

The overview, subsystem documents and the list of where data lives are in `ARCHITECTURE.md`. Nested `AGENTS.md` files hold area rules; list them with `git ls-files '*AGENTS.md'` and read the ones for the folders you touch.

## Behaviour

- **Persistence is native.** Undismissable notifications and repeating alarm sound while the app is closed are native-OS capabilities, not web ones. The server is the source of truth, the native client schedules exact on-device alarms so they fire offline, and FCM is the backup. Read `docs/alarm-architecture.md` and `docs/notification-behavior.md` before touching notifications.
- **Reminders and occurrences.** A `Reminder` is the definition a user manages; the scheduler expands it into independent `ReminderOccurrence` rows, one per firing. Read `.agents/guides/reminder-model.md` before changing reminder types, checklists, notes, schedule transitions, the occurrence lifecycle or notification content.
- **Data isolation.** There is no multi-tenancy; ownership is per user. Domain queries filter by the authenticated `userId` (`requireUserId(request)`). The only exceptions are an explicit `ReminderShare` grant, assignment progress scoped by `creatorId`, and aggregate-only admin counts; their rules are in `apps/api/AGENTS.md` and `docs/auth-architecture.md`.

## Conventions and gotchas

- TypeScript everywhere with strict mode intact. `verbatimModuleSyntax` is on, so type-only imports use `import type`.
- Non-trivial modules carry a short JSDoc header naming what they own and any non-obvious invariants.
- Before setting up a checkout, changing the Prisma schema or `packages/shared`, or bumping devkit, read `.agents/guides/dev-environment.md`: the promo submodule, the shadow-database trap, and building the shared package before a lone test run.
- Generated files are not edited by hand: a Claude Code hook (`scripts/hooks/README.md`) rejects edits under `apps/mobile/android/` and `apps/mobile/ios/` and to files whose header says they are generated.

## Shared helpers (do not duplicate)

- API HTTP errors: throw `HttpError`, `badRequest`, `notFound` and friends from `apps/api/src/lib/http-error.ts`.
- API env: import `env` from `apps/api/src/lib/env.ts`; never read `process.env` in feature code.
- Prisma: import `prisma` from `apps/api/src/lib/prisma.ts`; a script builds its own client with `createPrismaClient` from `apps/api/src/lib/prisma-client.ts`.
- Realtime: `broadcast(userId, event)` from `apps/api/src/lib/realtime.ts`.
- Push: `dispatchToUser(userId, payload)` from `apps/api/src/lib/delivery/` (FCM and APNs).
- Email: `sendCloudflareEmail` from `apps/api/src/lib/cloudflare-email.ts`.
- Web HTTP: `apiFetch` from `apps/web/src/lib/apiClient.ts`; never bare `fetch` for JSON.
- Web realtime and caches: WebSocket events invalidate TanStack Query keys (`apps/web/src/lib/wsClient.ts`); components never poll.
- Repository owner and name: `SOURCE_REPOSITORY` from `packages/shared/src/repository.ts` (Windows: `UpdateService.cs`).

## Commands

The devkit-managed Compose stack is the complete development environment. Use the exact Node and npm versions in `package.json`.

| Command                                                                           | Proves                                                                                     | Does not prove                             |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------ |
| `npm run dev`                                                                     | Shared (watch), API and web run together                                                   | Anything native                            |
| `npm run validate`                                                                | Lint, tests, typecheck and Prisma schema validity; needs no database or `DATABASE_URL`     | Native Android, Windows or Linux behaviour |
| `npm run db:migrate`                                                              | Creates and applies Prisma migrations                                                      |                                            |
| `npm run db:seed`                                                                 | Fills a dev account with reminders in every type and state (`-- --keep`, `-- --email=...`) |                                            |
| `npm run build:linux`                                                             | The Linux host builds under the pinned Node runtime                                        | Linux desktop runtime behaviour            |
| `npm run test:desktop`, `test:android`, `test:integration`, `test:ios` (Mac only) | Toolchain suites (.NET, Android SDK, a `_test` database, Xcode), each a CI job (not iOS)   |                                            |
| `npm run verify:desktop`                                                          | Full Windows Debug compile, including XAML                                                 | That the app starts                        |
| `npm run install:desktop`                                                         | Installs a dev-signed build on Windows: the only check that sees packaging and startup     | Store certification                        |

`npm test` is `devkit-test`: every `*.test.ts(x)` except `*.integration.test.ts` and `external/`. Kotlin and Java changes have their own compile check (`apps/mobile/AGENTS.md`), and the Windows app has its own plus a CI job (`apps/desktop/AGENTS.md`); neither is optional before finishing. Windows builds go through the shared build bridge from WSL: use the `desktop` skill. CI (`ci.yml`) runs `validate` and the toolchain suites, iOS only when CI is started by hand, and every publishing workflow calls it as its gate.

## Release

Only the `release` skill bumps the version (with notes in `release-notes/`) and tags `android-v*`, `linux-v*` and `mac-v*`; `deploy` tags `v*`; Windows is `desktop-v*`. See `docs/development.md`. The skill ends by bringing the website's Persistent pages (product page and images) in line with the release and deploying them (REL-9, D-133), without waiting to be asked.

## Guidance map

| Guide, doc, or skill                              | Read or use when                                                             | Governs                                                                                      |
| ------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `.agents/guides/reminder-model.md`                | Changing reminder types, schedules, occurrences or notification content      | `apps/api`, `apps/web`, `apps/mobile`, `packages/shared`                                     |
| `.agents/guides/ui-conventions.md`                | Changing any screen, dialog or control                                       | `apps/web/src/**`                                                                            |
| `.agents/guides/dev-environment.md`               | Setting up a checkout, changing the schema or shared package, bumping devkit | `apps/api/prisma/**`, `packages/shared/**`, `package.json`, `scripts/dev/**`                 |
| `docs/auth-architecture.md`                       | Touching auth, sessions, passkeys or data isolation                          | `apps/api/src/routes/auth.ts`, domain queries                                                |
| `docs/data-event-contract.md`                     | Changing HTTP or WebSocket data flow or offline sync                         | `apps/api`, `apps/web/src/lib`, `apps/web/src/data`                                          |
| `docs/host-bridge-contract.md`                    | Changing a message, method or fallback between the page and a host           | `apps/web/src/native`, `apps/desktop`, `apps/electron-desktop`, `apps/mobile/android-plugin` |
| `docs/alarm-architecture.md`                      | Changing the notification, alarm or escalation mechanism                     | `apps/api/src/lib/delivery`, `apps/mobile`                                                   |
| `docs/notification-behavior.md`                   | Changing the user-facing done, silence or snooze guarantee                   | every surface                                                                                |
| `docs/desktop-architecture.md`                    | Changing the Windows tray app                                                | `apps/desktop/**`                                                                            |
| `docs/ios-architecture.md`                        | Changing the iOS app (in development, not released)                          | `apps/mobile/ios-plugin/**`, `apps/mobile/scripts/setup-ios.mjs`                             |
| `docs/linux-desktop-architecture.md`              | Changing the Linux tray host                                                 | `apps/electron-desktop/**`                                                                   |
| `docs/agent-access-architecture.md`               | Changing the OAuth server, MCP tools, consent page or connected apps         | `apps/api/src/lib/oauth/**`, `apps/api/src/lib/mcp/**`, `integrations/**`                    |
| `docs/localization.md`                            | Changing copy, catalogs or locale handling                                   | `packages/shared/src/messages/**`, all UIs                                                   |
| `ARCHITECTURE.md`                                 | Orienting, or changing where the product stores data                         | repo-wide                                                                                    |
| `docs/development.md`                             | Running, testing or releasing                                                | repo-wide                                                                                    |
| `docs/deployment.md`                              | Deploying, server config, backup, export or account deletion                 | `Dockerfile`, `compose.server.yml`, `nginx.server.conf`                                      |
| `scripts/hooks/README.md`                         | A Claude Code hook blocked an edit                                           | `scripts/hooks/**`, `.claude/settings.json`                                                  |
| `commit` skill                                    | Committing here                                                              | repo-wide                                                                                    |
| `deploy`, `release` skills                        | Deploying the server, releasing Android and web                              | `compose.server.yml`, `.github/workflows/release.yml`                                        |
| `desktop` skill                                   | Building, packaging or installing the Windows app                            | `apps/desktop/**`                                                                            |
| `verify` skill                                    | Confirming a change works in the running app                                 | all surfaces                                                                                 |
| `audit-docs` skill                                | Checking docs and agent files for drift                                      | `docs/**`, `**/AGENTS.md`, `.agents/**`                                                      |
| `test-android-device`, `store-screenshots` skills | Testing on a physical phone; refreshing store images                         | `apps/mobile`, `store-assets/**`                                                             |

Skills live in `.agents/skills/`; Claude Code reads them through the `.claude/skills` symlink.

## Keeping docs current

| What changed                                                     | Update                                                                                                         |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| A file, command, script or setting that agent files name         | Every `AGENTS.md`, guide and skill naming it, in the same commit                                               |
| Reminder types, schedules or occurrence lifecycle                | `.agents/guides/reminder-model.md`                                                                             |
| A UI convention                                                  | `.agents/guides/ui-conventions.md`                                                                             |
| A message, method, event or fallback between the page and a host | `docs/host-bridge-contract.md`, in the same commit as the code                                                 |
| Auth, data flow, alarms, notification guarantee, a desktop host  | The matching contract in the guidance map                                                                      |
| An environment variable                                          | `.env.dev.example` or `.env.server.example`, `compose.server.yml` (enforced by `apps/api/src/lib/env.test.ts`) |
| A place the product writes data, or what deletion removes        | `ARCHITECTURE.md` (Where data lives), `docs/deployment.md`                                                     |
| A generated directory or generator                               | `scripts/hooks/generated-file-guard.json` and `scripts/hooks/README.md`                                        |
