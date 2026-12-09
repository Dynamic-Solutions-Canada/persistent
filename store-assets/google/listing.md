# Google Connected Apps (Gemini): application

Google lists third-party MCP servers in the Gemini app and AI Mode through the [Connected Apps Platform](https://developers.google.com/connected-apps), a preview you apply to join; there is no open submission. Until Persistent is accepted, a Gemini user can add it themselves in the Gemini web app under Settings > Connected apps > Add a custom app, with `https://persistent-reminders.app/mcp` ([Google's help](https://support.google.com/gemini/answer/17209137): US, 18+, personal Google accounts, English). Requirements below are from Google's prerequisites page, read 2026-12-09.

Status: prepared, not applied.

## Apply

Apply at [connected.google.com/console/help/?apply](https://connected.google.com/console/help/?apply) with a Google account that can accept the program agreement for Dynamic Solutions.

## Once accepted

1. **Domain verification:** the Connected Console gives a JSON challenge. Put it in the server `.env` as `GOOGLE_CONNECTED_APPS_CHALLENGE='<json>'` and restart the API; it is served at `https://persistent-reminders.app/.well-known/google-connected-apps` with status 200 and no redirect.
2. **Listing fields:**
   - Name: Persistent
   - Description (one sentence, under 30 words): "Reminders that keep nagging until you confirm they're done: ask what's due, set reminders, snooze them, or mark them done."
   - Category: Productivity (cannot be changed later)
   - Icon: `apps/web/public/icon-512.png` (512 x 512 PNG, under 1 MB)
   - Capabilities (three or more): see what is nagging and coming up; create one-time and repeating reminders; change checklists and schedules; snooze, complete and undo; search history.
   - Example prompts (three or more): "What's nagging me right now?", "Remind me to call the pharmacy on Friday at 10 a.m.", "Add sunscreen to my packing list."
   - Terms of service: `https://persistent-reminders.app/terms`
   - Privacy policy: `https://persistent-reminders.app/privacy`
   - Website: `https://www.dynamic-solutions.ca/persistent`
   - MCP endpoint: `https://persistent-reminders.app/mcp` (one global endpoint, Streamable HTTP, OAuth 2.1)
3. Cloudflare sits in front of the API with its default settings, which do not filter by IP, so Google's fetcher ranges need no allowlisting today. Any bot or WAF rule added later must exempt `/mcp`, `/oauth/*` and `/.well-known/*`.
