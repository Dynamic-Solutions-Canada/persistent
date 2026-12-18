# Deployment

How the production service at `persistent-reminders.app` is run, configured and looked after. Development is in [development](development.md); the parts of the system are in [ARCHITECTURE.md](../ARCHITECTURE.md).

## The server

Production is one Docker image, built from `Dockerfile`, serving the API and the built web app on one origin, plus PostgreSQL; both are defined in `compose.server.yml`. The server holds a git checkout and a filled-in `.env` behind the shared nginx reverse proxy, whose site file for this product is the tracked `nginx.server.conf`. TLS is terminated upstream.

PostgreSQL is pinned to an exact version (`postgres:16.16-bookworm`) in `compose.server.yml`, matching CI (`ci.yml`) and development (`devkit.config.mjs`). The other apps on the server use the same image tags, so a floating tag such as `16-bookworm` refreshed for one of them could restart this database on a new version at this app's next deploy. To upgrade, change the tag in all three places together; the deploy's `up` pulls the new tag because the server does not have it yet.

Deploy from a clean, pushed tree with the `deploy` skill, or directly:

```bash
npm run deploy:prod            # dump, update, build, wait for health, install the nginx site
npm run deploy:prod -- --dry-run
```

The deploy script is devkit's generated `scripts/deploy/deploy-over-ssh.mjs`; its settings are the `deploy` block in `devkit.config.mjs`, and what it does is in [devkit's README](https://github.com/Dynamic-Solutions-Canada/devkit#deploying). It refuses unless the tree is clean and `HEAD` is a freshly fetched `origin/main`, runs `npm run validate`, then on the server: refuses a checkout with tracked changes; dumps and verifies the database into `.backups/` in the checkout, keeping the newest ten; fast-forwards `main` and the submodules (the web build imports the promo catalog, so publish a promo commit before pushing a Persistent commit that references it); runs `docker compose up --build --wait` and stops with the logs if a service is not healthy; installs `nginx.server.conf` as `conf.d/persistent.conf` if it changed, keeping the old file and rolling back if `nginx -t` fails; and prunes dangling images.

The target comes from your local `.env`: `DEPLOY_SSH_HOST`, `DEPLOY_REPO_PATH`, `DEPLOY_NGINX_SITES_DIR` (the nginx sites folder on the server; required, with no default, so the deploy stops before contacting the server without it), and `DEPLOY_SSH_PORT` when your ssh config does not set it.

The `Image Check` workflow builds the production image on every change that affects it and fails if it runs as root, so a broken build shows up before a deploy.

Each deploy labels the image with the commit and release it was built from (`org.opencontainers.image.revision` and `.version`): the deploy script exports `DEPLOY_REVISION` and `DEPLOY_VERSION` (the root `package.json` version, which the `release` skill keeps equal to the web app's), and `compose.server.yml` passes them to the build. `docker inspect persistent-api` shows what is running.

The nginx site file is the tracked `nginx.server.conf`, which the deploy installs as `conf.d/persistent.conf` in the shared nginx container. It includes the shared proxy's `cloudflare-real-ip.inc` and `proxy-headers.inc` (from the private apps-nginx repo), so the API sees the visitor's address and `X-Forwarded-Proto: https`; those files must already be on the server, or the deploy's `nginx -t` fails and the old site file is restored.

## Addresses

`persistent-reminders.app` is the public address; `www.persistent-reminders.app` redirects to it. Both are proxied Cloudflare records in the `persistent-reminders.app` zone, pointing at `apps.dynamic-solutions.ca` like the other products on the server.

Email (sign-in codes, invitations, escalations) goes out from `noreply@mail.persistent-reminders.app` (`CLOUDFLARE_EMAIL_FROM_EMAIL` in the server's `.env`) through Cloudflare Email Sending. `mail.persistent-reminders.app` is onboarded as a sending domain in the Cloudflare dashboard (Email Service > Email Sending), which added its bounce MX, SPF, DKIM and `p=reject` DMARC records to the zone; Gmail reports DKIM, SPF and DMARC passing. The earlier sender, `mail.dynamic-solutions.ca`, stays onboarded; Persistent no longer uses it.

`persistent.dynamic-solutions.ca`, the original address, is served identically and never redirected, for two reasons:

- **Installed apps still load it.** Android builds before 0.37.0 have it built in, and Windows and Linux installs keep the server address they saved, until a host new enough to move itself is asked to (below). Every native host treats another host as an external link, so a redirect would open the browser instead of the app.
- **It is the passkey domain.** Passkeys stay bound to the RP ID they were created under, so `WEBAUTHN_RP_ID` stays `persistent.dynamic-solutions.ca` and the new address uses it through Related Origin Requests ([auth architecture](auth-architecture.md)). Android also checks `assetlinks.json` on that host. Keep the host, its DNS record and `WEBAUTHN_RP_ID` for as long as any passkey exists.

The server's `.env` therefore lists both origins, the public one first, since email links use it:

```bash
CLIENT_ORIGIN=https://persistent-reminders.app,https://persistent.dynamic-solutions.ca
WEBAUTHN_RP_ID=persistent.dynamic-solutions.ca
```

Set `WEBAUTHN_RP_ID` before, or in the same deploy as, moving the new address to the front of `CLIENT_ORIGIN`; otherwise the RP ID follows the first origin and every existing passkey stops working.

`MOVE_SESSIONS_TO=https://persistent-reminders.app` moves signed-in pages from the original address to the public one without signing anyone in again: browser tabs through a one-time server handoff, and the Android, Windows and Linux hosts by copying their own session ([auth architecture](auth-architecture.md#moving-sessions-to-the-public-address)). It is off while unset. Turn it on only once the host releases that can move themselves are out, since an older host simply stays where it is, and turn it off again to stop every move at once; nothing else needs to change back.

## How production config reaches the container

The server's `.env` is **not** copied into the image; `.dockerignore` excludes it at any depth. `lib/env.ts` does `import 'dotenv/config'`, so a baked-in copy would both embed secrets (the database password, the Cloudflare token) in a distributable layer and hide the container's real configuration from `docker inspect`.

Instead, compose uses the host `.env` for substitution, and `compose.server.yml` lists what the api service actually receives. **Adding a variable to the schema is not enough:** a key read by `apps/api/src/lib/env.ts` but missing from that `environment:` block is silently `undefined` in production, which looks like a disabled feature. `apps/api/src/lib/env.test.ts` enforces that every schema key is declared in `compose.server.yml` or as a `Dockerfile` `ENV`.

So to add config: the schema in `env.ts`, then `environment:` in `compose.server.yml`, then the value in the server's `.env`, then redeploy.

To rename a variable a deployed server already sets, keep reading the old name for one release: `renamedSetting` in `env.ts` prefers the new name, falls back to the old one, and the API logs `deprecated setting` at startup while the old one is in use. Rename the line in the server's `.env` after that deploy, and remove the fallback in the following release.

| Renamed setting       | Formerly             | Old name read until                       |
| --------------------- | -------------------- | ----------------------------------------- |
| `ANDROID_APP_ORIGINS` | `ANDROID_APP_ORIGIN` | the release after the one that renamed it |

The API container runs as the image's unprivileged `node` user (uid 1000), so a file mounted into it, such as the FCM service-account key under `.secrets/` or the Sign in with Apple and APNs keys under `.secrets/apple/`, must be readable by uid 1000 on the host. An unreadable key does not stop the API: it stays healthy and logs `fcm auth failed` on every push. Compose marks the container healthy once `GET /api/health` answers.

## Web analytics

`UMAMI_SCRIPT_URL` and `UMAMI_WEBSITE_ID` in the server's `.env` turn on browser-only visit counting with the shared, self-hosted Umami (LOG-9, D-117). With both set, `GET /api/analytics-config` gives the web app the tracker's settings and the Content Security Policy allows the tracker's origin; with either empty, no tracker loads and the CSP names no analytics host. The web app never loads it inside the Android, Windows or Linux apps, sends no query strings, hashes, identifiers in paths or page titles beyond the app's name, and honours Do Not Track (`apps/web/src/lib/analytics.ts`). The privacy page's Analytics section describes it to users.

## Administrators

`ADMIN_EMAILS` in the server's `.env` lists, comma-separated, the verified addresses whose accounts start with the admin role when they are first created; `compose.server.yml` passes it to the API, and `.env.server.example` shows the format. Grants are stored in the database: sign-in never re-applies them, so removing an address revokes nobody, and an empty value only means no new account becomes an administrator.

The `20261007120000_admin_statistics` migration still names the original administrator's address, in the one-time grant it ran when applied. It is left unchanged on purpose: an edited migration makes `prisma migrate dev` demand a reset of every development database that already applied it, and the address remains in history either way. It is the only place the repo names a personal address.

## Backup, export and deletion

### Backup

All service data is in PostgreSQL, in the `persistent-data` Docker volume on the server. The maintainer is responsible for backups, which work in two layers (CTR-12 in the shared standards):

- **Whole-server backup:** the server is backed up whole at the hypervisor (Proxmox) level, which covers this product's volumes along with everything else on the host. This is in place today.
- **Pre-deploy dumps:** every deploy dumps and verifies the database before the checkout or containers change, and keeps the newest ten in the server checkout's `.backups/` (folder mode 700, each dump 600). They start with the first deploy on devkit's generated script.

#### Restoring a dump

A dump is a gzipped plain `pg_dump` of the `persistent` database, verified when it is taken by `gzip -t` and by its closing "PostgreSQL database dump complete" line. To restore one, load it into an empty database of the same PostgreSQL major version (16), then point the API at it:

```bash
gzip -dc <dump>.sql.gz | docker compose -f compose.server.yml exec -T db psql -U "$POSTGRES_USER" -d <empty database> -v ON_ERROR_STOP=1
```

Restore into a fresh database rather than over the live one, check it (`npx prisma migrate status` against it should report the schema up to date), and only then switch to it.

**Tried on 2026-11-18** (CTR-12) on disposable `postgres:16-bookworm` containers: a database migrated to all 28 migrations and filled with `npm run db:seed` synthetic data was dumped exactly as the deploy will dump it, verified, and restored into a second empty database. Row counts matched, Prisma reported the schema up to date, and a dump of the restored database was identical to the original apart from its timestamps.

A backup holds the same personal data and secrets as the live database and needs the same protection.

### Export

A signed-in user downloads their own data from **Settings > Account > Download my data** in a web browser: one JSON file, `persistent-export-YYYY-MM-DD.json`, dated in the account's time zone (UTC when that zone is not recognised). It holds the account details, every owned reminder with its settings, history and who it is shared with (members, and people invited or asked who have not answered yet), reminders shared with the user (title, owner and the user's own alert state), share requests the user has not answered yet (title and owner), assignments in both directions, and the names and dates of passkeys, sessions and push registrations. It never holds a credential: no session secret, passkey key, push endpoint or sign-in code. Timestamps in the file are UTC.

The Windows and Android apps open the page in the default browser (an Android app older than this feature shows where to go instead). The Linux app does the same when its version supports it; older AppImages show where to go instead. Each account can export three times an hour. See [account export](auth-architecture.md#account-export).

### Account deletion

A user deletes their account from **Settings > Account** in any app, or from the public page at `https://persistent-reminders.app/delete-account`, which store listings link to. Deletion asks the user to type their email address, is immediate, and cannot be undone: there is no soft-delete or restore window.

Deleting the account removes, in one transaction, the user and everything that cascades from it: sessions, passkeys, reminders, occurrences, push registrations, shares and share requests the user created or received, connected AI assistants and their tokens, and their sign-in codes. Registered assistant clients are not personal data and stay until the hourly prune removes unused ones. What remains afterwards:

- **Assignments the user received:** the creator keeps the progress record; an active assignment, or one still waiting for the user to accept, becomes declined, and the recipient's address is replaced by "(deleted account)".
- **Reminders shared with the user by others:** they stay with their owners; only the user's access is removed.
- **Operational logs:** the account's internal id stays in the API container's log ("account deleted", and "account exported" for each export) until it rotates out; container logs are capped at five 10 MB files. No email address or reminder content is logged.
- **Backups:** a deleted account remains in server backups, and in pre-deploy dumps once they exist, taken before the deletion, until those expire.
