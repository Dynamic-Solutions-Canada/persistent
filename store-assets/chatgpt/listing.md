# ChatGPT plugin directory: submission

Submit at [platform.openai.com/plugins](https://platform.openai.com/plugins) ("Upload new or existing plugin"). The package is [`integrations/chatgpt-plugin/`](../../integrations/chatgpt-plugin/): listing text, capabilities, example prompts, the sign-in settings and the eight review test cases all live in its `plugin.json` and `mcp.json`, and the dashboard imports them read-only. Requirements are from OpenAI's [submission](https://developers.openai.com/plugins/deploy/submission), [app review](https://developers.openai.com/plugins/deploy/app-review), [guidelines](https://developers.openai.com/plugins/plugin-guidelines) and [authentication](https://developers.openai.com/plugins/build/auth) pages, read 2026-12-09.

Status: version 0.39.0 was submitted on 2026-12-10 and rejected by 2026-12-30: "The medication reminder workflow collects medicine names and optional quantities and units. Please remove this collection path from the ChatGPT plugin." Version 0.39.1 answers it (see Data and policies below) and was submitted on 2026-12-30; the decision is pending. Its server change has been live since v0.46.1 (2026-12-30), which the review needs because it reads the live tools. Keep the review account on until the decision.

## Before submitting

1. **Verify the organization.** In [organization settings](https://platform.openai.com/settings/organization/general), complete business verification as Dynamic Solutions (or individual verification). Only an owner, or a member with Apps Management Write, can submit, and an unverified developer name is rejected.
2. **The review account** (approved 2026-12-09 for the duration of reviews, and turned on in production that day with v0.39.1): to turn it on again later, restore `REVIEW_ACCOUNT_EMAIL` and `REVIEW_ACCOUNT_CODE` in the server `.env` from `~/.secrets/persistent/server/play-review-account.env`, restart the API, and check it has sample reminders (it does as of 2026-12-09: ten from the store screenshots, including checklists, a note and repeating reminders, plus an "Evening vitamins" medication reminder, which ChatGPT must not show). Reviewers need sign-in without MFA or an emailed code. Remove the two lines again once ChatGPT and any other pending review have approved.
3. **Try it yourself** in ChatGPT: [chatgpt.com/plugins](https://chatgpt.com/plugins), "Add custom MCP server", URL `https://persistent-reminders.app/mcp`, OAuth. Run the five positive test cases below.
4. **Record the demo video** (required): a short screen recording of connecting Persistent in ChatGPT, signing in and choosing Allow, then three or four of the test prompts, with the result visible in the Persistent app (for example "Completed by ChatGPT" in History). Upload it somewhere a reviewer can open without signing in (an unlisted YouTube video works) and put its URL in `review.demo_recording_url` in `plugin.json`.
5. **Build the ZIP:** `integrations/chatgpt-plugin/build.sh` writes `tmp/persistent-chatgpt-plugin.zip`. It refuses to build while the demo URL is still the placeholder.

## Submitting

1. Upload the ZIP and choose the verified developer identity.
2. **Domain verification:** the dashboard shows a challenge token. Put it in the server `.env` as `OPENAI_APPS_CHALLENGE=<token>` and restart the API; it is then served at `https://persistent-reminders.app/.well-known/openai-apps-challenge`. Run the dashboard's check.
3. **Authentication:** the package declares OAuth with Client ID Metadata Documents (`client.mode: cimd`), so no client id or secret is entered. ChatGPT's stable redirect, `https://chatgpt.com/connector_platform_oauth_redirect`, needs no allowlisting: the server accepts any https redirect a client's metadata lists, and it sends `iss` on every authorization response, which is the condition for that stable redirect.
4. **Review details:** give the review account's address and code in the dashboard's reviewer credentials form, never in the ZIP or this repository. Instructions to paste: "Sign in at the consent page with the email address below, choose 'Use email instead', and enter the code below as the sign-in code. The account has sample reminders. Medication reminders are not available through this plugin: no tool accepts or returns medicine names or quantities, and a list that leaves one out says it is incomplete."
5. **Data and policies:** the server is first-party. Medication reminders are hidden from ChatGPT's connection only, decided on 2026-12-30 after the rejection above: no medicine fields, no medication type, and existing ones are never listed or changed (`apps/api/src/lib/mcp/medication-policy.ts`). A list that leaves one out carries a notice that does not name the kind. A user can still type anything into a plain reminder's title. Keep medical examples out of the listing and test cases.
6. Submit. OpenAI rescans tools daily; a changed tool stays on its previous definition until the update passes review, and changing the server's host needs a new plugin.

## Notes

- Every tool sets `readOnlyHint`, `destructiveHint` and `openWorldHint` explicitly, as the guidelines require.
- `mcp.json` puts the OpenAI sign-in settings on the server entry, as OpenAI's docs show; the generic Agent Plugins schema does not allow that key, so `plugin.json` validates against it and `mcp.json` follows OpenAI instead.
- The listing name avoids "MCP" and "Plugin", per guideline 1.3.
