# Claude Connectors directory: submission

Everything the directory portal asks for, in its order, ready to paste. Submit at [claude.ai/directory/manage](https://claude.ai/directory/manage) from a paid Claude account, choosing **MCP connector**. How the connector works is in [`docs/agent-access-architecture.md`](../../docs/agent-access-architecture.md); the portal's requirements are from Anthropic's [submission](https://claude.com/docs/connectors/building/submission) and [review criteria](https://claude.com/docs/connectors/building/review-criteria) pages, read 2026-12-09.

Status: prepared, not submitted. The listing goes to the Community review path by default; Anthropic may escalate it to Verified review, which tests every tool by hand.

## Before submitting

The portal's Test & launch step asks you to confirm that every tool was run, either in MCP Inspector or as a custom connector in Claude. Do it as a custom connector, since that also proves sign-in through claude.ai:

1. In Claude, Settings > Connectors > Add custom connector, URL `https://persistent-reminders.app/mcp`. Connect, sign in to Persistent, choose Allow.
2. In a new chat, run the prompts below in order. Each line names the tool it should call. Use a throwaway reminder, not a real one.

| Prompt                                                                                   | Tool                                   |
| ---------------------------------------------------------------------------------------- | -------------------------------------- |
| "Remind me to water the test plant, right now."                                          | `create_reminder`                      |
| "Make a test checklist called Packing with Passport and Charger, every day at 6 p.m."    | `create_reminder`                      |
| "What's nagging me right now?"                                                           | `list_needs_attention`                 |
| "Snooze the test plant reminder for 10 minutes."                                         | `snooze_occurrence`                    |
| "Mark the test plant reminder done." then "Actually, undo that."                         | `complete_occurrence`, `undo_complete` |
| "Show me the Packing reminder." then "Add Socks to it and move it to 7 p.m."             | `get_reminder`, `update_reminder`      |
| "What's coming up this week?"                                                            | `list_upcoming`                        |
| "List my reminders that mention test."                                                   | `list_reminders`                       |
| "What did I complete recently?"                                                          | `search_history`                       |
| "Make a note called Test note with a checklist: one, two." then "Tick one on Test note." | `create_reminder`, `check_item`        |
| "Delete the test plant reminder, the Packing reminder and Test note."                    | `delete_reminder`                      |

3. In Persistent, check that History shows "Completed by Claude", then disconnect the test connection in Settings > Account if you like (the directory install will make its own).

## 1. Connection

- **Server URL:** `https://persistent-reminders.app/mcp`

## 2. Tools

Synced from the server; no action needed. All twelve have a title and the applicable hint, and names are under 64 characters:

| Tool                   | Title                            | Hint                   |
| ---------------------- | -------------------------------- | ---------------------- |
| `list_reminders`       | List reminders                   | readOnlyHint           |
| `get_reminder`         | Get a reminder                   | readOnlyHint           |
| `list_upcoming`        | List upcoming firings            | readOnlyHint           |
| `list_needs_attention` | List reminders needing attention | readOnlyHint           |
| `search_history`       | Search history                   | readOnlyHint           |
| `create_reminder`      | Create a reminder                | destructiveHint: false |
| `update_reminder`      | Change a reminder                | destructiveHint        |
| `delete_reminder`      | Delete a reminder                | destructiveHint        |
| `complete_occurrence`  | Mark a firing done               | destructiveHint        |
| `undo_complete`        | Undo a completion                | destructiveHint        |
| `snooze_occurrence`    | Snooze a firing                  | destructiveHint        |
| `check_item`           | Tick a checklist item            | destructiveHint        |

## 3. Listing

- **Server name:** Persistent
- **One-liner** (under 200 characters):

  > Reminders that keep nagging until you confirm they're done. Ask Claude what's due, set and change reminders, snooze them, or mark them done.

- **Description** (under 2,000 characters):

  > Persistent is a reminder app built for the things you cannot afford to miss: a reminder keeps coming back, on your phone or at your desk, until you confirm it is done. With this connector, Claude can work with your Persistent reminders directly.
  >
  > Ask Claude what is nagging you right now or what is coming up this week, and it reads your reminders, checklists, medication reminders, notes and history, including reminders other people have shared with you. Ask it to remind you about something, and it creates the reminder with the schedule you describe: once, daily, on certain weekdays, monthly, yearly, or right now. It can change a reminder's text, checklist or schedule, snooze a reminder, tick checklist items, mark a reminder done, undo a completion, and delete reminders.
  >
  > You stay in control. Claude can change the reminders you can change in the app, including ones you share with other people, who see those changes. It cannot share reminders, invite people, email anyone or change your account. Everything it adds or completes is labelled with its name in the app, and a completion can be undone. Times follow your own time zone.
  >
  > You sign in with your Persistent account (email code, passkey or Google) and approve the connection, and you can disconnect it at any time in Persistent under Settings > Account. Persistent is free to use on the web, with apps for Android, Windows and Linux.

- **Categories:** Productivity (add Health only if the portal offers it and you want medication reminders to be discoverable there)
- **Documentation URL:** `https://www.dynamic-solutions.ca/persistent#ai-assistants`
- **Privacy policy URL:** `https://persistent-reminders.app/privacy`
- **Support contact:** `contact@dynamic-solutions.ca`
- **Icon:** [`../play/graphics/icon.png`](../play/graphics/icon.png) (512 x 512 PNG, generated from `assets/brand/`)
- **URL slug:** `persistent` (permanent once published)

## 4. Use cases

1. **Check what needs doing.** "What's nagging me right now?" or "What do I have coming up tomorrow?"
2. **Capture a reminder mid-conversation.** "Remind me to call the pharmacy on Friday at 10 a.m." or "Remind me every Monday and Thursday at 8 p.m. to take out the bins."
3. **Keep checklists current.** "Add sunscreen to my packing list" or "Tick passport off my travel checklist."
4. **Close the loop.** "I've taken my evening medication, mark it done," or "Snooze the dentist reminder for an hour."
5. **Review what got done.** "When did I last water the plants?"

## 5. Company

- **Company name:** Dynamic Solutions
- **Website:** `https://www.dynamic-solutions.ca`
- **Primary contact:** your name and email (not filled in here)

## 6. Authentication

- **Authentication requirement:** required (OAuth 2.1 with PKCE; every tool acts on the signed-in user's account)
- **Authentication methods:** Dynamic Client Registration and Client ID Metadata Documents are both supported; the server advertises `client_id_metadata_document_supported` with `none` token auth, so Claude uses CIMD.
- **Anthropic-held OAuth client:** none. Leave the client ID and secret fields empty.
- Claude's callback, `https://claude.ai/api/mcp/auth_callback`, and Claude Code's loopback callbacks are accepted without configuration.

## 7. Data handling

- **API:** first-party. The MCP server is part of Persistent's own API, on the product's own domain.
- **Personal health data:** yes. Medication reminders (medicine names and doses) are readable and writable through the connector, and the privacy policy says so.
- **Sponsored content:** no.

## 8. Test & launch

- Confirm the tools were exercised (see "Before submitting").
- Do not put any credentials in the portal.
- **If Verified review asks for a test account:** the review sign-in path (`REVIEW_ACCOUNT_EMAIL` and `REVIEW_ACCOUNT_CODE`, `docs/auth-architecture.md`) was cleared from production on 2026-12-04 and is saved in `~/.secrets/persistent/server/play-review-account.env`. Restoring it means putting both lines back in the server `.env` and restarting the API; give the reviewer the address and code by email only, and fill that account with sample reminders first. Community review needs none of this.

## 9. Compliance acknowledgments

All seven are required. Each is accurate for this connector:

| Acknowledgment               | Why it holds                                                                                                                                   |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Directory guidelines         | Separate read and write tools, accurate descriptions, actionable errors, compact paginated results                                             |
| First-party API usage        | The server is Persistent's own API on its own domain                                                                                           |
| Financial transactions       | None: no payments, transfers or purchases                                                                                                      |
| AI media generation          | None: no image, video or audio generation                                                                                                      |
| Prompt injection             | Tool descriptions contain no instructions to call other tools; the server's instructions tell the assistant to treat user-written text as data |
| Conversation data collection | The server receives only tool arguments; it never asks for or stores conversation content, memory or files                                     |
| Public documentation         | `https://www.dynamic-solutions.ca/persistent#ai-assistants`, live since 2026-12-09                                                             |

## After it is listed

Update the website section and `README.md` to mention the directory listing, and record the listing URL and review path here.
