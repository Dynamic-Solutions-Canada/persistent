# Home Assistant integration

How Home Assistant connects to a Persistent account: the OAuth sign-in, the versioned integration API, the event stream, and the HA custom integration built on them. This is the contract between `apps/api` and `integrations/home-assistant/`; change both together.

## Decisions

- **HA connects out.** The integration holds a WebSocket to Persistent, the same way the web app does. Persistent never calls a user-supplied URL, so there is no server-side request forgery surface and HA needs no inbound access (no port forwarding or Nabu Casa). Events that happen while HA is offline are not replayed; the integration resyncs its state on every reconnect.
- **OAuth sign-in.** HA shows "Sign in with Persistent", the user approves on a Persistent consent page, and HA holds a refreshable token. Persistent is the OAuth 2.0 authorization server for one built-in public client.
- **Separate event types.** A first fire, a snooze revival and an escalation are different triggers, so an automation runs only for what it asked for. There is no missed event: firings nag until done, and the server no longer marks any as missed.
- **Same visibility as the app.** HA sees exactly the reminders the account sees: its own, plus reminders shared with or assigned to it.
- **Two-way.** HA can create reminders, and complete or snooze a firing.

## OAuth

Persistent implements the authorization code grant with PKCE (RFC 6749, RFC 7636), for public clients only.

| Item          | Value                                                                                                                                                                                                                                                                         |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client        | `home-assistant`, built in (`apps/api/src/lib/oauth/clients.ts`); no client secret, PKCE `S256` required                                                                                                                                                                      |
| Redirect URI  | Exactly `https://my.home-assistant.io/redirect/oauth`, the fixed redirect Home Assistant uses for cloud OAuth. My Home Assistant forwards the browser to the user's own instance. No other redirect is accepted, so a consent page can never send a code to an arbitrary site |
| Scope         | `reminders`: read reminders and firings, create reminders, complete and snooze firings. Nothing in account, sign-in, sharing, export or deletion                                                                                                                              |
| Authorize     | `GET /oauth/authorize` is a web app page. It requires a signed-in session, names the client and what it can do, and on approval calls `POST /api/oauth/authorize`, which returns the redirect URL carrying the code                                                           |
| Token         | `POST /api/oauth/token`, form-encoded, `grant_type` `authorization_code` or `refresh_token`                                                                                                                                                                                   |
| Revoke        | `POST /api/oauth/revoke` (RFC 7009), and from Settings > Connected apps                                                                                                                                                                                                       |
| Code          | Single use, 5 minutes, bound to the client, redirect URI and code challenge                                                                                                                                                                                                   |
| Access token  | Opaque, 1 hour                                                                                                                                                                                                                                                                |
| Refresh token | Opaque, rotated on every use. A grant unused for 90 days expires. Presenting an already-rotated refresh token revokes the whole grant (reuse detection)                                                                                                                       |

Secrets are stored only as SHA-256 hashes, like sessions. An approval creates one `OAuthGrant` per authorization; the user sees each grant under Settings > Connected apps with when it was created and last used, and can revoke it. Revoking a grant revokes its tokens and closes its open event streams.

### Bearer tokens reach only the integration API

`Authorization: Bearer` is accepted under `/api/integration/` and nowhere else. A token can never sign in, change the account, manage passkeys or sharing, export or delete the account. Cookie sessions are not accepted under `/api/integration/`, which keeps the two surfaces from leaking into each other.

## Integration API v1

Base path `/api/integration/v1`. Shapes live in `packages/shared/src/integration.ts` and are versioned separately from the web app's internal API, which may change freely. A breaking change ships as `v2` alongside `v1`.

| Method and path              | Purpose                                                                                                                                                               |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /account`               | Account id and display name, for the config entry's unique id and title. No email                                                                                     |
| `GET /reminders`             | Every reminder the account can see, with its contents                                                                                                                 |
| `GET /firings`               | Firings that currently need attention (fired, snoozed or escalated), with their reminder's contents                                                                   |
| `POST /reminders`            | Create a reminder. A focused input: title, optional notes and checklist items, and when (an instant, or minutes from now). Defaults follow a reminder made in the app |
| `POST /firings/:id/complete` | Mark a firing done, exactly as the app's Done does                                                                                                                    |
| `POST /firings/:id/snooze`   | Snooze a firing for a number of minutes                                                                                                                               |
| `GET /events`                | WebSocket upgrade: the event stream below                                                                                                                             |

Creates are rate limited per grant so a looping automation cannot flood an account.

## Event stream

One JSON message per event, after a `hello` message; `resync` asks the client to refetch (a share was revoked, or a change too broad to describe). The server sends WebSocket ping frames every 30 seconds and drops a client that stops answering. The client reconnects with backoff and refetches `/reminders` and `/firings` after each `hello`. The stream stays open past its access token's expiry; revoking the grant or deleting the account closes it with code 4401, which the integration treats as a request to sign in again.

| Event                                                      | When                                   |
| ---------------------------------------------------------- | -------------------------------------- |
| `reminder.fired`                                           | A firing first comes due               |
| `reminder.refired`                                         | A snoozed firing comes due again       |
| `reminder.escalated`                                       | A firing escalates                     |
| `reminder.completed`                                       | A firing is marked done, on any device |
| `reminder.snoozed`                                         | A firing is snoozed                    |
| `reminder.created`, `reminder.updated`, `reminder.deleted` | A reminder definition changed          |

Firing events carry the firing (id, status, times) and the reminder's contents (id, title, notes, type, checklist with ticks for that firing, whether it is shared or assigned). Definition events carry the reminder; `reminder.deleted` carries only its id, and is also what an account sees when a reminder stops being shared with it.

The stream is derived from the existing per-user `broadcast` (`apps/api/src/lib/integration-events.ts`), so it reaches exactly the accounts the app's own WebSocket reaches, and no call site emits it separately. Repeated broadcasts of one change are de-duplicated per account. A share recipient's app hears about the owner's fires and completions only as `reminder.changed`, so for a shared reminder the projection also raises a fire or completion made in the last two minutes. A recipient's own snooze and escalation arrive directly.

## The Home Assistant integration

Source: `integrations/home-assistant/`, exported to the public HACS repo per the shared standards (layout LAYOUT-5, distribution DIST-11, release REL-10, tests TEST-4). Domain `persistent`.

- **Setup:** an OAuth config flow with PKCE, registered by the integration itself so the user never types client credentials. PKCE is implemented on Home Assistant's long-standing `LocalOAuth2Implementation` rather than its newer PKCE class, to keep the minimum Home Assistant release low. Home Assistant sends the My Home Assistant redirect only when the `my` integration is loaded (part of `default_config`); otherwise it would send the instance's own URL, which Persistent refuses, so the flow stops early with an explanation. Re-authentication when a grant is revoked, and a diagnostics download without tokens or reminder contents.
- **Triggers:** one event entity per account (`event.persistent_reminders`) whose event types are the stream's events without the `reminder.` prefix, with the reminder's contents as event attributes.
- **Status:** sensors for the number of firings nagging now (fired or escalated) and the most recent of them. Snoozed firings are kept in state but not counted.
- **Actions:** `persistent.create_reminder`, `persistent.complete` and `persistent.snooze`. Complete and snooze take a firing id from a trigger, or a reminder id to act on that reminder's current firings.

## Testing

`scripts/dev/home-assistant.integration.test.ts` runs the whole flow against PostgreSQL: PKCE, the token reaching only the integration API, the stream, create and Done, refresh rotation with reuse detection, and revocation closing the stream. `npm run test:home-assistant` runs ruff and the integration's Python tests in Docker. `tests/fixtures/stream-events.json` in the integration is validated against the shared schema by `packages/shared/src/integration.test.ts`. None of these run Home Assistant itself; the config flow, entities and actions are checked only against a real installation.

## Data handling

HA receives reminder contents the account can see, over TLS, and stores what it stores (state history, the trigger attributes) in the user's own Home Assistant. Persistent stores only the grant and hashed tokens; account deletion removes them, and an account export lists connected apps without secrets.
