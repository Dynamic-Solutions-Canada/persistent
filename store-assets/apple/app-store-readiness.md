# Mac App Store readiness

Draft answers for the App Store Connect pages that still need filling in for the first Mac submission (Persistent, `ca.dynamicsolutions.persistent`, team G2YFY823CJ, macOS 26 and later). Each answer is drawn from the code and the existing Play and Microsoft declarations, and is the maintainer's to approve: privacy, age rating and export answers are legal declarations. Compiled 12 December 2026 against `main` at `99ec39a`.

## Where it stands

| Item                                                            | State                                                                                                                                                                                                                                   |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App record, name "Persistent: Reminders That Nag"               | Created                                                                                                                                                                                                                                 |
| Version                                                         | 0.3.0 (renamed from 1.0 to match the Electron package; Linux ships the same version line)                                                                                                                                               |
| Description, keywords, promotional text, support URL, copyright | Saved on 0.3.0                                                                                                                                                                                                                          |
| Build                                                           | The newest `mac-app-store.yml` upload is attached. Build 3 (12 December 2026) added the specific permission wording; build 4 drops the Android card. Both, processed as valid with no export-compliance question, and attached to 0.3.0 |
| Screenshots                                                     | Five en-US Mac screenshots (2560 x 1600, no alpha) uploaded 12 December 2026 and processed; captured in a VM (store-assets/README.md, "Mac App Store")                                                                                  |
| Subtitle, Productivity category, privacy policy URL             | Entered 12 December 2026                                                                                                                                                                                                                |
| Age rating 4+, no third-party content, Free in 174 territories  | Entered 12 December 2026, as approved by the maintainer. China mainland is excluded: it requires a security assessment and an AI-content filing                                                                                         |
| App Privacy labels, App Review information                      | Published and saved 12 December 2026                                                                                                                                                                                                    |
| Digital Services Act trader status                              | Answered by the maintainer, 12 December 2026                                                                                                                                                                                            |

## App information

- **Subtitle** (30 characters at most), suggested: `Reminders that won't let go` (27).
- **Category:** Productivity (as on Play). Secondary: none, or Utilities.
- **Privacy Policy URL:** `https://persistent-reminders.app/privacy` (live).
- **Content rights:** "No, it does not contain, show, or access third-party content."

## Age rating

Every question **None** or **No**, giving **4+**:

- No advertising, contests, gambling, loot boxes, dating, alcohol or drug references, weapons, violence, horror, profanity, sexual content, or mature themes.
- **Medical or treatment information / Health or wellness topics: No.** The app reminds people of whatever they type, medication included (the screenshots show a synthetic vitamin dose), but it supplies no medical content of its own.
- **Messaging and chat: No.** Sharing a reminder with an invited person syncs that reminder; there is no conversation feature.
- **User-generated content: No.** Shared reminders reach only people the owner invites by email and who accept; nothing is public, searchable or published to strangers. Answering Yes would bring guideline 1.2's report and block requirements, which do not fit private sharing.
- **Unrestricted web access: No.** The app shows only its own server's pages; other links open in the default browser (`apps/electron-desktop/src/security.ts`).
- Parental controls, age assurance, shared location, social media: No.

## App Privacy (nutrition labels)

Tracking: **No**. The Mac app loads no analytics (the web app's Umami counter never runs inside an Electron host, `apps/web/src/lib/analytics.ts` `isNativeHostPage`), no advertising, no third-party SDKs, and no crash reporting.

Data collected, all **linked to the user**, none **used for tracking**, purpose **App Functionality** only:

| Apple category | Type               | What it is                                                                                                 |
| -------------- | ------------------ | ---------------------------------------------------------------------------------------------------------- |
| Contact Info   | Email Address      | The account's sign-in address (also a Sign in with Apple private relay address)                            |
| Contact Info   | Name               | The optional display name                                                                                  |
| User Content   | Other User Content | Reminders, checklists, notes, schedules, and the email addresses the user enters for sharing or escalation |
| Identifiers    | User ID            | The account id                                                                                             |

Not collected by the Mac app: location, contacts (address book), health data, financial info, browsing or search history, purchases, device identifiers, diagnostics, usage data. Server logs (`apps/api/src/lib/logger.ts`) hold operational events with safe identifiers such as the user id; check they match Play's answer before declaring nothing more. Account deletion removes the account's rows (`docs/deployment.md`), and `https://persistent-reminders.app/delete-account` explains it publicly.

These answers should agree with Play's Data safety form (`store-assets/play/play-readiness.md`); differences are Android-only (the FCM push token).

## App Review information

- **Sign-in required:** Yes. Use the review account: set `REVIEW_ACCOUNT_EMAIL` and `REVIEW_ACCOUNT_CODE` on the production server for the review window only (`docs/auth-architecture.md`), and give App Review that address and fixed code. Enter them yourself; they are not recorded here.
- **Contact:** your name, phone and email.
- **Notes,** suggested:

  > Persistent is a menu-bar app: after launch, click the bell icon in the menu bar to open it. Sign in with the email address above, ask for a code, then enter the code provided (no email is sent for this account). Sign in with Apple and Google are also available.
  >
  > To see the core feature, create a reminder due in a minute or two with Persistence set to Persistent. When it is due, macOS shows a notification that stays on screen until you press Done; closing it brings it back quietly at the next nag interval. Allow notifications when macOS asks, and keep the notification style "Persistent" (alerts) in System Settings > Notifications > Persistent.
  >
  > The app requires the Persistent web service at persistent-reminders.app and has no purchases.

## Pricing and availability

- **Price:** Free, with no in-app purchases (the same as Play and the Microsoft Store).
- **Availability:** every territory except China mainland. The listing is English only for now; the app itself is translated into six more languages.

## Export compliance

Persistent uses only the encryption built into macOS and Chromium for HTTPS, so it qualifies for the exemption: answer "None of the algorithms mentioned above". The Mac build already declares this (`ITSAppUsesNonExemptEncryption: false` in the `mac` `extendInfo` of `apps/electron-desktop/package.json`), so App Store Connect should not ask per build. Confirm the uploaded build shows no "Missing Compliance" warning.

## Before submitting

1. Deploy `main`, so the server accepts the Mac app and Sign in with Apple, with `APPLE_SIGN_IN_*` set (`.env.server.example`).
2. Count and migrate production reminders with no due date that are alarms or escalate (the rule #50 added).
3. Capture and upload the screenshots.
4. Install the TestFlight build on this Mac and check sign-in, notifications and Start at sign-in in the sandbox.
5. Set the review account on the server, then submit 0.3.0.
