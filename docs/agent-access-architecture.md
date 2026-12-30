# Agent access architecture

Read when: changing how AI agents (Claude, Gemini, ChatGPT and other MCP clients) reach a user's reminders, the OAuth server, the MCP endpoint, or the connected-apps settings.

## Goal

A signed-in user can connect an AI assistant to their Persistent account and ask it to list, create, change, snooze, complete and delete reminders. One server covers every assistant that speaks the Model Context Protocol (MCP): Claude (web, desktop, mobile, Claude Code), Gemini (CLI, and the Gemini app's custom connected apps), ChatGPT, Cursor and others.

Decisions:

| Decision          | Choice                                                                                                                                                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Protocol          | A remote MCP server inside `apps/api`, Streamable HTTP transport                                                                                                                                                                                              |
| Sign-in           | OAuth 2.1 with the existing sign-in methods (passkey, email code, Google), a consent screen, revocable per app                                                                                                                                                |
| Scope of v1       | Reminders only. No managing sharing, invitations, assignments or escalation contacts                                                                                                                                                                          |
| Completion        | Agents may mark firings done, like any other edit, and may undo it                                                                                                                                                                                            |
| Distribution      | A Claude Code plugin from this public repo first, then a submission to Claude's Connectors directory                                                                                                                                                          |
| Others' reminders | Agents can do what the user can do in the app: read and change reminders shared with the user, shared by the user and assigned to the user, and delete the ones the user owns. Until December 2026 they could change only reminders that involved nobody else |
| Medication        | Included like any other type, and disclosed as health data in the directory listing and privacy policy. Hidden from ChatGPT, whose directory refuses it                                                                                                       |
| Consent           | One combined consent in v1; the scopes are already split so a read-only option can be added later                                                                                                                                                             |

## Overview

```
Assistant (Claude, Gemini, ...)
  │  1. POST /mcp without a token → 401 + WWW-Authenticate: resource_metadata=...
  │  2. GET  /.well-known/oauth-protected-resource/mcp
  │  3. GET  /.well-known/oauth-authorization-server
  │  4. Browser → /oauth/authorize → /connect/<request id> (sign in if needed, consent)
  │  5. Redirect back with ?code=&state=&iss=
  │  6. POST /oauth/token (PKCE verifier, resource) → access + refresh token
  ▼
POST /mcp  Authorization: Bearer <access token>
  → tool handler → reminder services (the same code the REST routes use)
  → broadcast(userId, ...) so every open app updates live
```

Everything is served by the existing API container on the product's origin. nginx already proxies `/` to the API, which registers the new routes before its static web handler.

- **Base URL:** the issuer and the canonical MCP URL are `publicAppUrl`, the first `CLIENT_ORIGIN` (`https://persistent-reminders.app` in production), so tokens never depend on which hostname a request used. In production `/mcp`, `/oauth/*` and the OAuth `/.well-known/*` documents answer only on that host (`isCanonicalRequest`, comparing the Host header as the session move does); the original host, which still serves the app, gets 404 for them. Outside production every host is accepted, because the Vite proxy rewrites Host; `apps/web/vite.config.ts` proxies these paths to the API in dev.
- **The service worker leaves these paths alone.** The web app's worker answers page navigations itself (network first, the cached app shell offline), so `apps/web/serviceWorkerConfig.ts` excludes `/oauth`, `/mcp` and `/.well-known` along with `/api` and `/ws`, and passes redirects through: before v0.39.2 it turned the `/oauth/authorize` redirect into the app shell, which sent a browser that had ever opened Persistent to the home page instead of the consent page. A browser still on a worker from v0.39.1 or earlier gets the old cached app on its first attempt and lands on the home page; that visit installs the current worker, and the next attempt reaches the consent page (checked in production on 2026-12-09). Later workers keep `/oauth` with the server, and if the app is ever served at an `/oauth/` address anyway, its fallback page (`OAuthRelayPage`) reloads once to complete the request. The worker's rule is copied into `sw.js` as source text, so it must not refer to anything outside itself (v0.39.2 broke the offline fallback that way; `serviceWorkerConfig.test.ts` now runs the rule from its source alone). The Android app declares no verified app links, so these pages open in whatever browser the assistant launched.
- **Cloudflare sits in front of nginx.** Its bot and WAF rules must never challenge `/mcp`, `/oauth/*` or `/.well-known/*`: those callers are servers or CLI tools that cannot solve a challenge.

## MCP endpoint

- **Path:** `https://<product origin>/mcp`. This exact string (lowercase, no trailing slash) is the canonical resource URI: Claude requires the protected-resource metadata's `resource` to equal the URL the user entered, and tokens are bound to it as their audience.
- **Transport:** Streamable HTTP, stateless. Each POST builds a server for that request, with no `Mcp-Session-Id`, and replies with JSON (no long-lived streams in v1). GET and DELETE return 405. The current SDK (`@modelcontextprotocol/sdk` 1.32.2) negotiates protocol revisions up to 2025-11-25. The 2026-07-28 revision removes sessions entirely, so a stateless server already fits it; we adopt it when the SDK ships it. The SDK accepts zod 4, so tool schemas are built from `packages/shared`.
- **Origin check:** a request carrying an `Origin` header that is not one of `CLIENT_ORIGIN`'s origins gets 403. Server-to-server callers normally send none (unverified for every client; to be confirmed while testing each one). Browser-based MCP clients, which would need CORS, are not supported in v1.
- **Bearer only, and only here.** A dedicated middleware on `/mcp` resolves the bearer token to `request.userId` and the granted scopes. It ignores the session cookie. Conversely, `attachUser` never accepts a bearer token, so an agent token can never reach account deletion, export, passkeys, sharing, admin or any other `/api` route. Tokens in query strings are rejected.
- **nginx:** no change. `/mcp` goes through the main `location /`, and `nginx.server.conf` already turns `proxy_buffering` off for the whole site.

## OAuth server

The API is both the authorization server and the resource server. The issuer is the product origin (no path).

### Discovery

| URL                                         | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/.well-known/oauth-protected-resource/mcp` | RFC 9728: `resource` (the canonical MCP URL), `authorization_servers: [<issuer>]`, `scopes_supported`, `bearer_methods_supported: ["header"]`                                                                                                                                                                                                                                                                                                      |
| `/.well-known/oauth-protected-resource`     | The same document, for clients that probe the root                                                                                                                                                                                                                                                                                                                                                                                                 |
| `/.well-known/oauth-authorization-server`   | RFC 8414: `issuer`, `authorization_endpoint`, `token_endpoint`, `registration_endpoint`, `revocation_endpoint`, `response_types_supported: ["code"]`, `grant_types_supported: ["authorization_code", "refresh_token"]`, `code_challenge_methods_supported: ["S256"]`, `token_endpoint_auth_methods_supported: ["none"]`, `client_id_metadata_document_supported: true`, `authorization_response_iss_parameter_supported: true`, `scopes_supported` |

An unauthenticated or expired call to `/mcp` returns 401 with `WWW-Authenticate: Bearer error="invalid_token", resource_metadata="<PRM URL>"` (the SDK's bearer middleware). Every token carries both scopes in v1, so no tool call is refused for scope; a read-only token, if offered later, gets a tool error naming the missing permission.

`offline_access` is not listed in `scopes_supported` (the spec says servers should not); refresh tokens are always issued to the authorization-code grant. Claude refreshes on 401 and up to 5 minutes before expiry; other clients' refresh behaviour is to be confirmed while testing.

### Client registration

Agents arrive with no prior relationship, so both open mechanisms are supported:

- **Client ID Metadata Documents (CIMD)**, preferred by the 2026-07-28 spec and by Claude when advertised together with `none` auth. The `client_id` is an HTTPS URL; on first use the server fetches the JSON document there and checks that its `client_id` matches the URL exactly and that the requested `redirect_uri` is one it lists. Claude Code's own document declares `http://localhost/callback` and `http://127.0.0.1/callback`; loopback redirects match ignoring the port. The client must be able to use the token endpoint without a secret: a document whose `token_endpoint_auth_method` is absent or `none`, or which lists `none` in `token_endpoint_auth_methods_supported`, is accepted (ChatGPT's prefers `private_key_jwt` and supports `none`, and follows the `none` our metadata offers).
- **Dynamic Client Registration (RFC 7591)**, deprecated by the spec but still what many clients send. `POST /oauth/register` takes JSON, registers a public client (`token_endpoint_auth_method: none`) and returns its id.
- No Anthropic-held confidential client in v1; it is optional in the directory and Claude Code does not use it.

Abuse limits:

- **CIMD fetching is an outbound request chosen by a stranger.** Fetch only `https` URLs on port 443 whose host resolves to public addresses (reject loopback, private, link-local and metadata ranges after DNS resolution, and connect to the checked address), follow no redirects, time out after 5 s idle or 10 s in total, read at most 10 KB, and cache by `Cache-Control` for at most 24 h. Rate-limit fetches per client host.
- **DCR:** rate-limited per IP (500 an hour, and token requests 1,000 per 15 minutes, far above the SDK's defaults, because an assistant's backend calls from a few shared addresses); redirect URIs must be `https` or loopback `http`; a registration never used to complete a grant is deleted after 7 days.
- Every redirect URI is matched exactly against the registered or published list, apart from the loopback port rule.

### Authorization and consent

1. `GET /oauth/authorize` validates everything before showing any page: a known or fetchable client, an exact redirect URI, `response_type=code`, `code_challenge_method=S256`, `resource` equal to the canonical MCP URL, and known scopes. A request that fails before the redirect URI is trusted shows an error page; after that, errors go back to the client as OAuth error redirects carrying `state` and `iss`.
2. The validated request is stored server-side (10 minutes) and the browser is sent to `/connect/<request id>`, a web page. The page receives only the request id, never a return URL, so there is no open redirect.
3. If the browser has no session, the page shows the normal sign-in (passkey first, email code, Google) in place, then continues. The resulting session is an ordinary web session.
4. The consent view names the client (`client_name` from its metadata, plus the redirect host so a look-alike name is visible; a loopback host is described as an app on this computer), lists what it will and will not be able to do in plain words, and offers Allow and Deny. Helmet's `frame-ancestors 'self'` keeps other sites from framing it.
5. Allow posts to `POST /api/oauth/requests/:id/approve` (cookie-authenticated, and refused unless `Origin` is one of `CLIENT_ORIGIN`). The server creates or extends the user's grant for that client and returns the redirect URL with a single-use code, `state` and `iss`. Deny returns `error=access_denied` the same way. Deny and disconnect only take access away, so they skip the Origin check, which the native hosts' web views could not pass.

A repeat authorization from a client the user already approved still shows the consent view in v1. Clients that register through DCR get a new client id per connection, so reconnecting one lists it again in Settings (each row can be disconnected); clients using a metadata document keep one id and one row.

### Tokens

Opaque random secrets, stored only as SHA-256 hashes, the same model as `Session`. They are looked up on each request, so revocation is immediate.

| Token              | Lifetime                           | Notes                                                                                                                                  |
| ------------------ | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Authorization code | 60 s, single use                   | Bound to client, redirect URI, PKCE challenge, resource and scopes. A second use revokes every token from that code.                   |
| Access token       | 1 hour                             | Audience is the canonical MCP URL; any other audience is refused.                                                                      |
| Refresh token      | 60 days idle, rotated on every use | Returned with the response that invalidates the old one. Reuse of a rotated token revokes the grant. Invalid ones get `invalid_grant`. |

`/oauth/token` accepts `application/x-www-form-urlencoded` (Claude's requirement; a JSON-only parser returns 415) and must answer within 10 s. `/oauth/revoke` follows RFC 7009.

### Scopes

| Scope             | Allows                                                                        |
| ----------------- | ----------------------------------------------------------------------------- |
| `reminders:read`  | Every read-only tool                                                          |
| `reminders:write` | Every tool that changes data, including completing and deleting; implies read |

Consent shows both together in v1; the split exists so a read-only option can be offered later without changing issued tokens.

## Tools

Rules every tool follows (from the Connectors directory review criteria):

- Separate read and write tools; no generic "call the API" tool.
- Each has a `title`, and `readOnlyHint: true` or `destructiveHint` set honestly. Names are at most 64 characters, `snake_case`.
- Descriptions say exactly what the tool does and nothing else: no instructions to call other tools, no text taken from reminder content.
- Invalid input returns an actionable message ("`version` is stale: the reminder changed since you read it; call get_reminder and retry"), never a bare "Bad Request".
- Times are ISO 8601. Inputs without an offset are read in the account's `timeZone`; outputs carry the offset and the zone name.
- Reminder titles, notes and checklist text are user content. Tool results mark them as data, and the server never interprets them as instructions.
- Results are compact: lists are paginated (default 25) and omit fields the agent did not ask for.

| Tool                   | Hint            | Does                                                                                                                                   |
| ---------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `list_reminders`       | read-only       | Search and filter the user's reminders (text, type, scheduled or note)                                                                 |
| `get_reminder`         | read-only       | One reminder with its schedule, checklist, notes, next firings and `version`                                                           |
| `list_upcoming`        | read-only       | Firings due in a time window, soonest first                                                                                            |
| `list_needs_attention` | read-only       | Firings that are currently nagging (fired, not done), including snoozed ones                                                           |
| `search_history`       | read-only       | Past firings (done or missed), using the same search as History                                                                        |
| `create_reminder`      | not destructive | Create a reminder of any type with a schedule (or none, or a note). No `shares` field. Fires immediately if already due, as in the app |
| `update_reminder`      | destructive     | Change any of the create fields; a `checklist` replaces the list, keeping items by id. Requires `version` from `get_reminder`          |
| `check_item`           | destructive     | Tick or untick a checklist item on one firing (or on a note)                                                                           |
| `complete_occurrence`  | destructive     | Mark one firing done; idempotent. Refused for a firing that is not yet due, as in the app                                              |
| `undo_complete`        | destructive     | Reopen one completed firing, with the app's Undo done rules                                                                            |
| `snooze_occurrence`    | destructive     | Snooze one nagging firing for some minutes or until a time (the app's own limits); a firing that is not nagging is unchanged           |
| `delete_reminder`      | destructive     | Delete a reminder the user owns with all its firings and history, clearing any live alarm everywhere, as the app's Delete does         |

### Medication reminders and ChatGPT

OpenAI rejected the ChatGPT plugin on 2026-12-30 for collecting medicine names and quantities, so a ChatGPT connection has no access to medication reminders. `lib/mcp/medication-policy.ts` owns the rule, and every other assistant keeps full access.

- **Who:** a client whose id or any redirect address is on `chatgpt.com` or `openai.com`. Its name is not used. The verified token carries the answer as `medicationReminders`, so existing connections follow it without reconnecting.
- **Tools:** the `MEDICATION` type and the `medications` field are absent from the schemas, and the descriptions and server instructions do not mention medications.
- **Reads:** medication reminders and their firings are left out of every list. When that happens the result has a `notice` saying the list is incomplete and to open Persistent, without naming the kind. For `list_reminders` and `search_history` the notice ignores the search, so a search cannot probe for a hidden name.
- **By id:** reading, changing, snoozing, completing or deleting one is refused with the same advice.
- **Not covered:** a plain reminder whose title or details mention a medicine is ordinary text and is not filtered.

Fields an assistant can set: title, details, type, checklist, medications, schedule (`none`, `never`, `once`, `daily`, `weekly`, `monthly`, `yearly`), start and end dates, persistence and alarm escalation after N minutes. Sounds, Android shade prominence and email escalation are never set by an assistant and are carried through unchanged on update (`lib/mcp/reminder-input.ts`); the shared `reminderInputSchema` is always the final check. A reminder with no due date (`none`) can be neither an alarm nor escalate: when an assistant removes a schedule, the alarm and escalation it carried are dropped; asking for either on an undated reminder is refused.

Write access is the app's own: the shared reminder operations admit the owner and every share member, and only the owner may delete. `lib/mcp/access.ts` adds no restriction except hiding medication reminders from ChatGPT (below). It looks up how the reminder relates to the user, so each result carries:

- `access`: `owned`, `shared_by_you` (a pending invitation or share request counts), `shared_with_you` or `assigned_to_you`, so the assistant can say who else a change reaches.
- `canDelete`: whether the user owns it. Deleting a reminder someone else owns is refused with an explanation. Deleting a shared one removes it for everyone, and deleting an assigned one declines the assignment, as in the app.
- `canChange`: always true. It stays because plugins installed before December 2026 tell the assistant not to write without it.
- `scheduleTimeZone`: the owner's zone, which the schedule's clock times and dates are in. Firing instants are still given in the user's own zone.

An update writes back the whole definition it read, so `findReadableReminder` must return the caller's own personal settings (`toReminderForActor`); the owner's shade prominence would otherwise land on the member's grant.

The change applied to every existing connection at once, without a new consent. Text on a shared reminder may be written by someone else, so the server instructions tell assistants to treat it as data.

Not in v1: sharing and invitations, assignments, escalation contacts and email escalation settings, silencing, account settings, export.

### Attribution

So the user can always tell what an agent did:

- `Reminder.createdByAgent` holds the client name of the assistant that created it, and the reading view shows "Added by <name>".
- `ReminderOccurrence.acknowledgedByAgent` holds the name of the assistant that marked it done, and History shows "Completed by <name>". Undo done clears it.
- Every tool call is logged with the grant id, tool name and outcome (no reminder content).

The names are copied when the action happens, so they survive the grant being revoked.

### Rate limits

Per grant (`lib/mcp/tool-kit.ts`), in addition to the per-IP limits on the OAuth endpoints: 120 tool calls per minute, 60 writes per minute, and 50 new reminders per hour. A limited call returns a tool error saying so. A runaway agent therefore cannot create hundreds of reminders that all start nagging at once. The limiter is the existing in-memory one, which suits the single API instance.

## Shared code, not duplicated code

Every operation a tool uses lives in `apps/api/src/lib/reminder-operations/`, called by both the REST route and the tool: the route parses the request with the shared schema and shapes the response, and the operation owns access checks, version locks, materialization, firing, dismissals, broadcasts and native sync nudges. The routes were moved there unchanged, with the existing route tests as the proof.

Layout:

| Location                                | Owns                                                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `apps/api/src/lib/reminder-operations/` | Reminder writes, firing actions, firing feeds and reads shared by routes and tools                     |
| `apps/api/src/lib/oauth/`               | Addresses and lifetimes, clients store, CIMD fetcher, tokens, grants, pending requests, retention      |
| `apps/api/src/routes/oauth.ts`          | Discovery documents, `/oauth/authorize`, and the SDK's token, registration and revocation handlers     |
| `apps/api/src/routes/oauth-consent.ts`  | `/api/oauth`: the consent page's and Settings' cookie-authenticated calls                              |
| `apps/api/src/lib/mcp/`                 | Server factory, read and write tools, access policy, agent input, presentation, time, the tool wrapper |
| `apps/api/src/routes/mcp.ts`            | `/mcp`: Origin check, bearer check, stateless transport                                                |
| `packages/shared/src/oauth.ts`          | Consent request and connected-app shapes, scope ids                                                    |
| `apps/web/src/pages/ConnectPage.tsx`    | Consent (App.tsx shows the normal sign-in first when signed out)                                       |

**SDK auth helpers.** The SDK's token, registration and revocation handlers and its bearer middleware are used over our provider (`lib/oauth/tokens.ts`) and clients store (`lib/oauth/clients.ts`): they bring PKCE verification, form parsing, spec-shaped errors, CORS and their own rate limits. Its authorize handler and metadata router are not: they cannot add `iss` (RFC 9207), advertise CIMD, or use `/oauth/*` paths, so `/oauth/authorize` and the metadata documents are ours.

## Data

New Prisma models, all cascading from `User` (or from their grant) so account deletion removes them:

- `OAuthClient`: DCR registrations and cached CIMD documents (id or URL, name, redirect URIs, logo URL, last used).
- `OAuthAuthorizationRequest`: pending consent requests (10 minutes).
- `OAuthGrant`: user, client, scopes, created, last used, revoked. This is the "connected app".
- `OAuthAuthorizationCode` and `OAuthToken` (access and refresh): hashed secrets with expiry, grant, audience and the code they descend from.
- `Reminder.createdByAgent` and `ReminderOccurrence.acknowledgedByAgent`: the assistant's name, copied at the time.

Grants and their codes and tokens cascade from `User`, so account deletion removes them. Account export lists connected assistants (name, scopes, connected, last used and disconnected dates), never token material. The scheduler's hourly prune (`lib/oauth/retention.ts`) deletes expired requests, codes and tokens, and registered clients never used within a week.

## Settings: connected apps

Settings > Account has an **AI assistants** section after Passkeys, in the same row pattern (`components/ConnectedAppsSection.tsx`): the address to give an assistant (sent by the server, since a native host's page may not be on the public origin), then each grant with its name, when it was connected and last used, and Disconnect, which revokes the grant and all its tokens at once. Connecting and disconnecting broadcast `connectedApp.changed`, so other open clients refresh the list.

## Distribution

1. **Claude Code plugin, from this repo.** A `.claude-plugin/marketplace.json` at the repo root listing one plugin in `integrations/claude-plugin/`, containing an `.mcp.json` pointing at the hosted `/mcp` URL and a short skill explaining the reminder model (definitions versus firings, why done matters, time zones). Users install it with `/plugin marketplace add Dynamic-Solutions-Canada/persistent`.
2. **No Gemini CLI extension.** An extension must sit at the root of its own repository, and Google has replaced Gemini CLI with Antigravity CLI for most users. Gemini CLI users add the server under `mcpServers` with `httpUrl` instead.
3. **Claude Connectors directory**, with every portal field prepared in `store-assets/claude/listing.md`, submitted at `claude.ai/directory/manage` once the server is live and every tool has been exercised as a custom connector. Requirements, from Anthropic's submission and review pages: remote HTTPS server, OAuth, tool titles and annotations, accurate descriptions, a privacy policy URL, a public documentation URL, a support contact and icon, and a test account with sample data for Verified review. Claude's web, desktop and mobile apps redirect to `https://claude.ai/api/mcp/auth_callback`; Anthropic's traffic comes from `160.79.104.0/21`, which the Cloudflare rules above must not block.
4. **ChatGPT plugin directory**, from the package in `integrations/chatgpt-plugin/` (listing text, OpenAI sign-in settings, review test cases; `build.sh` makes the ZIP), with the steps in `store-assets/chatgpt/listing.md`. Its domain challenge is served from `OPENAI_APPS_CHALLENGE`.
5. **Gemini:** Google's Connected Apps Platform is an application-only preview (`store-assets/google/listing.md`; challenge from `GOOGLE_CONNECTED_APPS_CHALLENGE`). Until then, Gemini users add the `/mcp` URL as a custom app.
6. **Official MCP Registry** as `app.persistent-reminders/persistent` (`server.json` at the repo root), which other directories read. The namespace is proven over HTTP: `MCP_REGISTRY_AUTH` holds the public key line served at `/.well-known/mcp-registry-auth`, and the private key is in `~/.secrets/persistent/mcp-registry/`. Publish with `MCP_PRIVATE_KEY=$(cat ~/.secrets/persistent/mcp-registry/private-key.hex) mcp-publisher login http --domain persistent-reminders.app`, then `mcp-publisher publish`; bump `version` in `server.json` for each publish.

The app's icons (`/icon*.png`, `/icon.svg`, `/maskable-icon*.png`, `/apple-touch-icon.png`) are served with `Cross-Origin-Resource-Policy: cross-origin` so directories can show them, and `/favicon.ico` answers with the PNG icon; every other file keeps helmet's same-origin policy.

Help has an "AI assistants" section (`/help#ai-assistants`), which the discovery documents link to. Help needs a session, so the directory listing still needs public documentation (the website's Persistent pages).

## Privacy policy

`PrivacyPage` has a paragraph saying that a connected assistant can read and change the user's reminders, including medication reminders (except for ChatGPT, which never sees them) and shared ones, under the user's authorization; that another member's assistant can do the same to a reminder they share; that the assistant's provider then holds whatever it reads under its own policy; and that Persistent stores only the grant, hashed tokens and attribution, never conversation content.

## Testing

- Unit tests: metadata-document URL shape, public-address and redirect-URI checks, cache lifetime, scope parsing, the production-only host gate, and agent reminder input (`lib/oauth/*.test.ts`, `lib/mcp/*.test.ts`).
- Integration test (`scripts/dev/agent-access.integration.test.ts`): register, approve (and refusal without Origin), PKCE, tools with attribution, adding a checklist item to a reminder shared with the user (keeping both people's personal settings), acting on its firing, delete refused for a member and allowed for the owner, changing reminders offered by and assigned to the user, a bearer token refused on `/api`, refresh rotation and reuse revoking the grant, code replay.
- Integration test (`scripts/dev/agent-medication.integration.test.ts`): a ChatGPT connection is offered no medication field, never receives a medication reminder from any read tool, is refused every action on one, and gets the notice only when something was left out; Claude's connection still sees everything.
- Checked by hand in development: the MCP SDK's own client (`auth()` and `StreamableHTTPClientTransport`) discovers the server from a 401, completes sign-in and consent, validates `iss` and calls tools, both through DCR and through Claude Code's published metadata document (`https://claude.ai/oauth/claude-code-client-metadata`), fetched live.
- Before submission: the server added as a custom connector in Claude and in Gemini CLI against production, calling every tool.
