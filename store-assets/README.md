# Store screenshot refresh

The carousel manifest is `manifest.json`. Play exports use real app captures in reusable phone frames, with a saved studio backdrop. Microsoft exports use the actual Windows tray flyout, including its native chrome. Capture commands do not publish a listing. The separate Store workflows publish only when requested.

[Open the image preview](review.png). The gallery Markdown files use relative image links; if a viewer does not render them, open the PNG files directly.

[Review all Play images](play/README.md) and [all Microsoft images](microsoft/README.md).

## Prepare the demo

Use the existing Devkit development stack. From its Node container, in `/workspace`:

```sh
npm run shots:prepare -- --email=demo@example.test --locale=de-DE
```

Every listing locale with its own record has its own screenshots, showing the operating system, the app and its sample data in that language; en-CA and fr-CA reuse en-US's and fr-FR's. The sample text is `demo-text.json` (one record per captured locale; `--locale` defaults to en-US), since the app never translates what a user typed. Its translations are drafts awaiting native review, like the listing's. The two capture loops below seed each locale before capturing it. The command accepts only that account and local development database hosts. It resets the demo reminders, preserves its sign-in methods, and creates a protected synthetic `alex@example.test` recipient with one completed assigned task. `fixture.json` records the generated reminder ids. Seed once per refresh, then keep those ids for the whole capture session. Dates are relative to preparation, with schedule-consistent passed firings, including Friday rather than Saturday for weekday reminders.

Sign in to that account on the local development origin. The development email-code response includes a preview code; use the ordinary verification endpoint without printing the code or session token. Never use production or a personal account. Set Enjoy Dark, Toronto timezone, and doodles off, and leave the app's language and formatting on the device setting. en-US keeps 12-hour times; the other locales use their own default time format (the capture scripts set this). Dismiss announcements and the native-app promotion. For phone captures only, hide the web-only “Get the app” button, which is absent in Android, following the previous listing capture convention. Keep actual app content unchanged.

## Google Play

The [Firebase Test Lab workflow](../docs/test-lab-store-captures.md) provides a
separate capture path on disposable devices, with a synthetic-only temporary
server and a free-only submission guard. Check its runtime verification status
before using its results as store sources.

Capture on the Pixel 5 test phone with the isolated demo Android app, following the native
capture setup below. Before each capture, dismiss every stray notification, including Android's ADB debugging notice, which can be swiped away while connected and comes back after each language switch, so swipe it again. The Wi-Fi name in the shade may stay or be cropped. Never use demo mode or change the phone's settings. The November 27, 2026 set came from the `android-vm` emulator with SystemUI demo mode as a one-off, because that run had already started (`raw/android/native/README.md`); the emulator remains the fallback when the phone is unavailable.

`scripts/dev/capture-phone-store.sh [locale ...]` is the capture path. It runs the whole
set for every Play listing locale: it seeds each locale, switches the phone's system
language (with Android 17's `cmd locale set-device-locale`, no helper app), restarts the demo app, prompts for each scenario with that
locale's sample names, saves each screen, and restores the original language on exit. Capture the full display for all eight images, including the
real status area and gesture bar. Both bars must be readable against the selected
theme, and unrelated notification icons must be absent. Do not add simulated
system chrome. Capture
these six app scenarios; the manifest determines final carousel order:

1. Current, Enjoy Dark. The plants, puppy, and part-completed morning checklist are visible.
2. Open “Get out the door” in its reading dialog, Enjoy Dark. Do not toggle items or Done.
3. Edit “Take vitamin D”, Enjoy Dark, showing the synthetic medicine name and 1000 IU dose. Do not save.
4. Create a draft reminder and open Share, Enjoy Dark. Stage `alex@example.test` in the dialog without saving or sending an invitation. Use ordinary input or the existing debug WebView endpoint for controlled fields and verify their state.
5. Notes, Enjoy Dark, showing “Trip packing”.
6. Assigned by me, Enjoy Dark, showing the completed synthetic parcel pickup.

The final carousel also includes the real notification shade and alarm described
below, immediately after Current, for eight images total. Eight is the Play
carousel limit. Keep marketing copy focused on the feature; do not put theme
names in the exported images. The notification image leads with the defining
behavior: swiping a reminder away does not complete it, and it returns until the
user explicitly confirms completion.

Save each full native capture to the manifest's `source` path for its locale (`raw/android/native/<locale>/`) after the RGB conversion below. Keep raw captures alongside the final exports so future caption/frame edits do not require recapturing the UI.

Run `npm run shots:render`. It writes one page per locale and screenshot, framed with that locale's `screenshotHeadlines` and `screenshotCaptions` from `play/listings.json` (en-US keeps its approved line breaks; a `\n` forces one). Each page breaks and sizes its headline with devkit's Store hero rule, imported from devkit itself: balanced lines, and up to 15 percent smaller to keep a lone word with its neighbours. Then run `npm run shots:export [-- <locale> ...]`. It serves the repository on a loopback port and starts a pinned headless Chromium (`mcr.microsoft.com/playwright`, version in the script) in a disposable Docker container capped at 1.5 GiB with no swap. Each page loads at **720 x 1280 CSS pixels** and a device scale of 1.5, waits for the captured image and for `document.documentElement.dataset.fit`, and is saved as a **1080 x 1920** RGB PNG in `play/<locale>/`. A page that reports `overflow` (its copy runs into the phone, outlined in red) is still written, and the command exits non-zero: shorten the copy and export again. The pages name Arial, Yu Gothic (Japanese) and Microsoft YaHei (Chinese); the export reads them read-only from the Windows fonts folder (`STORE_FONTS_DIR`, default `/mnt/c/Windows/Fonts`), rejects the image's own CJK fonts, and stops before rendering if a required font file is missing. No agent or desktop browser is involved.

The mockups use a small alternating angle and reusable CSS phone frame. The app pixels come exclusively from the raw screenshots. The saved background and generation prompt are in `marketing/`; reuse them for consistency. Google recommends avoiding device imagery and skew, but this carousel deliberately includes those stylized mockups at the maintainer's request.

After inspection, run `npm run shots:check`, which validates every export, fails for a listing locale without its own set (there is no fallback to en-US) and checks each locale has one headline and caption per screenshot. The curated Play files are the PNGs in `play/<locale>/`, the only copy: the publisher uploads them from there and the README embeds them. Preserve native permission demonstration videos, which serve a separate purpose.

### Real Android capture setup and native scenarios

Use an explicitly authorized physical-device session and the `test-android-device`
skill. Read the shared home-devices guide before connecting to `phone.home`;
wireless debugging ports rotate. Keep the phone unlocked with the shared helper's
temporary input keepalive, never by changing display or lock settings.

Keep the Store app and its personal account intact. Use the separate direct-debug
package, `ca.persistent.app`, with the protected demo account. In the existing Node
development container, build with `PERSISTENT_ANDROID_DEV_URL=http://localhost:5173
npm run build:android`, then install only the direct-debug APK. Forward the device's
port 5173 to the local web port with `adb -s <serial> reverse tcp:5173 tcp:<web-port>`.
Confirm the synthetic account in the app before proceeding. Enable notifications
and display-over-other-apps only for this demo package through the ordinary Android
permission screens. Both packages are named Persistent, so verify `ca.persistent.app`
and the demo version on App Info before changing a Settings toggle.

For the shade, expand the real Persistent notification group and the plant
reminder until Done and Snooze are visible. Do not press either. Dismiss stray
notifications first. The Wi-Fi name may stay or be cropped; any other crop or
retouch needs an explicit framing decision. Do not change network or other phone settings
to clean up the shot.

For the escalation alarm, select Enjoy Dark and let its native appearance synchronize. Create
one temporary synthetic reminder named "Check the oven", with body "Take the tray
out, then turn the oven off.", scheduled once for today at the current minute
(a reminder with no due date cannot escalate), persistence set to Persistent, and
escalation set to one minute. Use the ordinary app/API flow and leave the
reminder unconfirmed until it actually escalates. Capture after the native launch
animation settles, with Done, Snooze, and De-escalate visible. Verify there are no
other app notification icons in the status bar. Then force-stop only the demo package
to stop the sound promptly. Delete only the newly created reminder from the
verified local demo account. Never press Done for a screenshot.

Capture the actual screen with `adb -s <serial> exec-out screencap -p > <path>.png`.
The Pixel 5 captures at 1080 x 2340 and the emulator at 1080 x 2400 (the November 27, 2026 set); check each capture's actual size. Android captures are RGBA; run
`scripts/dev/convert-store-capture.ps1` with `-InputPath` and `-OutputPath` to save
the same dimensions and pixels as Store-compatible RGB. It uses the existing
Windows image runtime. If RemoteSigned rejects a WSL UNC script, execute a
reviewed copy from an owned Windows TEMP path, then remove that copy. Do not
change execution policy or install an image tool.

Use the saved native PNG in the manifest and render it with `shots:render` and `shots:export` in the same
phone composition as the app screens. After capturing, force-stop the demo app,
remove this session's ADB reverse/forward mappings and on-device inspection files,
and stop its owned keepalive. Leave the Store app, personal data, pairing keys,
and original display timeout unchanged.

Inspect immediately before each capture: live Android notifications can arrive
while waiting. Keep only Persistent's notification icon and the ordinary Android
status indicators in exported native screenshots: dismiss stray notifications, including
the ADB debugging notice, before each capture. Obtain approval for any retouch other than
cropping the Wi-Fi name.

## Microsoft Store

The first Microsoft screenshot is a generated hero (below); the other four are the real tray flyout on the Windows 11 test VM (`win11`), never on a personal desktop. `raw/microsoft/<locale>/` holds each listing locale's whole-desktop captures at 1:1 with the `.json` sidecar the capture helper writes; `microsoft/screenshots/<locale>/` holds the listing images rendered from them. Every manifest entry has `{locale}` in `file` and `source` (the hero in `source`), so a listing locale without its own captures fails `check:screenshots` and `check:hero`; there is no fallback to en-US. The manifest's `microsoft` entries follow winui-app-kit's schema (its `scripts/store/render-screenshots.py` header has the rules): each names its output under `microsoft/`, its `source`, `theme: "dark"`, `crop: "tray"`, the en-US caption and the alt text.

All listing locales are captured in one throwaway session on `win11` by windows-build-tools' `vm/app-test/capture-locales.sh` (its README, "Localized captures"), which `scripts/dev/capture-desktop-store.sh` runs with this repo's two hooks. Run it from the repo root on a weekday between 9:05 a.m. and 5:55 p.m. Toronto time (the seed dates each firing from the real clock, so earlier the cards read "Yesterday"). The wrapper pins the guest's taskbar clock to the time the run starts (`--time`), so it shows the same moment as the seed in every language, with the dev stack running and the newest dev package built (`npm run package:desktop:dev`, or set `CAPTURE_MSIX`):

```bash
source /development/windows-build-tools/vm/app-test/app-test.sh && app_test_use win11
APP_TEST_LOCK_MINUTES=90 app_test_lock
SHOTS_NODE_CONTAINER=<node container> scripts/dev/capture-desktop-store.sh [locale ...]
app_test_unlock
```

1. **Capture.** With no locales it captures every Microsoft listing locale with its own record.
   - **Session and languages (the driver):** starts the session with a 3840 x 2160 display at 200% scaling (the same 1920 x 1080 logical desktop; the renderer crops in logical pixels and averages each 2 x 2 block), pins the guest's clock to 10:30 a.m. today, and runs `screenshot-desktop.ps1 -Mode Prepare` (dark theme, the `img19.jpg` wallpaper). Per locale it switches Windows' display language, restarts and checks the desktop shows it. The session always ends with a rollback, so nothing persists and the base disk stays in en-US.
   - **Setup, once (`scripts/dev/capture-desktop-store-setup.sh`):** sets the `HKLM` WebView2 `AdditionalBrowserArguments` policy for `Persistent.Desktop.exe`, the only route that opens the WebView2 debug port for the packaged app, then installs the Windows App Runtime and the dev package.
   - **Capture, per locale (`scripts/dev/capture-desktop-store-locale.sh`):** the locales share the session, so it resets the app each time. It forwards the guest's `localhost:5173` to the dev stack's web server over an SSH reverse tunnel (the guest cannot reach the dev network directly), seeds the locale with `shots:prepare` in the Node container, and runs `capture-desktop-store.ps1` in the guest. That script restarts the app with `ServerUrl` set to `http://localhost:5173` (an MSIX app reads its settings from `%LOCALAPPDATA%\Packages\Persistent.Desktop_<publisher id>\LocalCache\Roaming\Persistent\settings.json`, not the real `%APPDATA%`), opens the flyout from the tray by automation ID, signs in to the demo account through the WebView2 debug port when it is not already (the demo-mode code never leaves the page), and sets Enjoy Dark, doodles off, no language or format override and the native-app promotion dismissed. It drives the web content by route and fixture id (no English names anywhere), checks the page is in that locale and each sidecar says 200%, and saves Current, the checklist reading dialog, the vitamin reminder editor (dose and Save visible; never saved) and Assigned by me. The hook copies them into `raw/microsoft/<locale>/` and each view's page text into `.artifacts/captures/microsoft/<locale>/`, beside the driver's `screen-after.png`. A locale that fails is reported and the loop goes on; rerun just those locales. Dismiss any announcement on the demo account beforehand: dismissals are kept per account, and the script does not touch them.
2. **Render** with `npm run shots:render`, which also runs winui-app-kit's renderer: each capture is cropped to the manifest's `size` from the bottom-right of the screen, taskbar included, with nothing composited, shaved or scaled, and written without an alpha channel (ASSET-9). Recaptioning needs no recapture; a new look does. `npm run check:screenshots` (part of `validate`) checks the sidecars, the sizes, the dark theme and that the captions equal the en-US `screenshotCaptions` in `microsoft/listings.json`; `shots:check` checks that every listing locale has one caption per screenshot.
3. **Hero** (D-123): Store search shows only the first screenshot, at about 320 x 180, so it is a generated hero: a blue panel (`#6EA8FE`, `#416397`, the bell's colours) with the icon, name, headline and subline, beside the locale's own real flyout from `raw/microsoft/<locale>/01-current-dark.png`, enlarged, cut below the second reminder and faded out at the bottom. Each listing locale has its own, `microsoft/screenshots/<locale>/00-hero-dark.png`, drawn from its `heroHeadline` and `heroSubline` in `microsoft/listings.json`; en-CA and fr-CA use en-US's and fr-FR's. Its caption is the subline. `npm run hero` (devkit-store-hero) draws them and `npm run check:hero`, part of `validate`, fails when one no longer matches its inputs; the first run downloads devkit's pinned fonts (about 27 MB) into the user's cache. Run both on Linux x64 with the pinned Node, since Japanese and Chinese line breaks follow Node's ICU data. New or changed headlines are approved by the maintainer, like any screenshot.

## Mac App Store

The Mac images are the real menu-bar flyout of the installed Mac App Store build, captured in a separate standard macOS account, `persistentdemo` ("Persistent Demo"), never the maintainer's own, so no personal menu bar, wallpaper or data appears. Create it once from an administrator account with `sudo scripts/dev/mac-demo-account.sh` (it also makes `/Users/Shared/persistent-shots`, where both accounts exchange captures), then log in to it once to finish macOS's setup screens.

`scripts/dev/capture-mac-store.sh` runs the session in three steps, en-US only for now:

1. `prepare`, in the maintainer's account with the dev stack running, on a weekday between 9:05 a.m. and 5:55 p.m. Toronto time (it refuses otherwise, since the seed dates firings from the real clock): seeds the demo account with `shots:prepare` and copies the script to the shared folder.
2. `capture`, in Persistent Demo, from `/Users/Shared/persistent-shots/`: turns on Dark appearance, points the app's saved server at `http://localhost:22750`, opens it, and waits while you sign in to `demo@example.test` (the development sign-in page shows the code), set Enjoy Dark with doodles off and dismiss announcements and the app promotion. It then prompts for Current, the "Get out the door" reading dialog, the "Take vitamin D" editor (never saved), Notes and Assigned by me; for each it hides Terminal, counts down eight seconds and saves the whole 2880 x 1800 screen.
3. `collect`, back in the maintainer's account: copies the captures to `raw/mac/en-US/` and writes each listing image to `apple/screenshots/mac/en-US/`, cropped to 2560 x 1600 from the top right (menu bar and flyout) with no compositing or scaling, and redrawn without the alpha channel App Store Connect rejects.

The first en-US set (12 December 2026, uploaded to App Store Connect as the Mac version's five screenshots) was captured in a macOS 26 virtual machine instead, because no one was at the Demo account: a [Tart](https://github.com/openai/tart) VM from `ghcr.io/cirruslabs/macos-tahoe-base`, switched to a 1440 x 900 HiDPI mode (2880 x 1800 pixels), on America/Toronto time, in dark mode with desktop widgets hidden, running an unsigned `electron-builder --mac dir` copy of the app (a VM cannot run the App Store build) pointed at the dev server through an SSH reverse tunnel, then cropped and flattened by `collect`. Start the VM with `tart run --no-audio`: otherwise it passes the Mac's audio through, and macOS asks for microphone access in the name of whichever app launched it. Two more traps: sign in only after the VM's time zone is set, because sign-in stores the device's zone on the account and the Assigned page formats times in it; and give the flyout a saved position (`placement: last`) and a height under 780 points so it sits under the menu bar and inside the crop.

## Verify and review

Run `npm run shots:check` and `npm run validate`. Generate the contact sheet without a browser using Windows PowerShell 7: `scripts/dev/render-store-review.ps1 -AssetsRoot <absolute Windows path to store-assets>` (add `-Locale de-DE` for another locale's sheet, written to `render/`). It reads the saved PNGs and writes `review.png`, without changing the store exports. The HTML renderer also writes `render/review.html` for interactive review. Both previews adapt to the manifest's Play and Microsoft image counts, and show the hero in every listing locale. Inspect every final image, not just dimensions: no clipped dialogs, loading frames, missing labels, personal data, stale themes, or duplicate reminder cards. Keep Play text above the phone and concise. Record the tested source revision and capture date when refreshing; do not upload screenshots for a theme that has not shipped without coordinating the app update.

The en-US Microsoft set was captured November 19, 2026, between 4:02 p.m. and 4:04 p.m. Toronto time, on `windows-dev` (Windows 11 10.0.26200) with the Debug dev package of desktop 0.6.1 showing the web app from the development working tree at `9d75add`, signed in only to the protected synthetic demo account. Play uses eight full-display captures. The native capture provenance is recorded in `raw/android/native/README.md`.

## Publishing an approved refresh

After deploying the matching hosted UI, run the existing `play-listing` workflow
in check mode and inspect its diff. The workflow publishes localized text by default. For an explicitly approved carousel refresh, run it with `images` enabled: it sets every language's phone screenshots from its own locale's `play` files, in manifest order (en-CA and fr-CA get en-US's and fr-FR's, since an empty Play set would fall back to English), inside the text edit. This replaces fleet decision D-098, under which the other languages inherited the English set. Run `check` first, which validates every locale's files and reports the plan, then `publish`. Approval: Ryan reviews English and one sample locale; the rest must pass the automated checks. The icon and feature graphic are not touched.
API success confirms a committed edit, not review submission. Open Publishing
overview in Play Console, inspect all pending changes, send the approved items
for review if needed, and confirm the phone screenshots appear under Changes
in review. Public availability remains a separate check after approval.
No Android version bump is needed for listing assets or hosted UI alone.

The `store-publish` workflow validates the Microsoft manifest and release notes (`node scripts/deploy/publish-windows-store-assets.mjs --check` plans every listing locale with no Store call),
uploads the new native package as a draft, then replaces every listing locale's
screenshots: that locale's hero first, then its own four captures in manifest order,
each captioned in that locale, with the current screenshots removed after the new
set and the logos kept. The images travel in one archive with the package, under
the same `.msixupload` filename registered by the CLI, and the draft is read back to
confirm each listing's display order before anything is committed.
and commits the combined submission only in publish mode. It preserves other
listing fields, logos, languages, pricing, and package policy. The approved notes
are `release-notes/desktop-<version>[.<identity>].md`, sent to every listing locale. Draft mode leaves the complete package and
listing for review. A successful submission is still subject to Store processing
and certification; inspect its status before claiming the update is live.

Windows GitHub releases use the same en-US file, with the disclosure line added by CI. Write and approve a version's notes in every wording before tagging it; see `release-notes/README.md`.

Store requirements: [Google Play preview assets](https://support.google.com/googleplay/android-developer/answer/9866151) and [Microsoft screenshots](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msix/screenshots-and-images). Recheck them for future submissions.
