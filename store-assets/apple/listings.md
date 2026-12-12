# App Store listing text

`listings.json` is the source for the Mac App Store text, in en-US only for now: the app itself is translated into seven languages, and the other listing languages are still to be written. It was exported from App Store Connect on 12 December 2026, the day 0.3.0 was submitted. Edit it here first, then copy the change to App Store Connect; no workflow publishes it yet.

| Field             | Limit                                                          |
| ----------------- | -------------------------------------------------------------- |
| `title`           | 30 characters, unique across the App Store                     |
| `subtitle`        | 30 characters                                                  |
| `promotionalText` | 170 characters; the only text that can change without a review |
| `fullDescription` | 4,000 characters                                               |
| `keywords`        | 100 bytes in total, separated by commas with no spaces         |

`npm run shots:check` enforces these limits, checks that the screenshots are exactly the ones named in `../manifest.json`, and refuses text that names another platform.

## Claims to keep true

- Alerts run only while Persistent is open and the Mac is awake.
- Notifications stay on screen only with the Persistent notification style.
- Done takes two steps unless the person turned the confirmation off.
- No ads, tracking or third-party analytics in the app.

The privacy, age rating and other console answers are in [app-store-readiness.md](app-store-readiness.md).
