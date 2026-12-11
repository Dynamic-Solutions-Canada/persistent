#!/usr/bin/env bash
# Capture the Microsoft Store tray-flyout set in every listing locale on the win11 test VM
# (store-assets/README.md, "Microsoft Store"), in ONE throwaway session, through windows-build-tools'
# vm/app-test/capture-locales.sh. That driver starts the session, prepares the 200% desktop and pins
# the clock, runs this repo's setup hook once (capture-desktop-store-setup.sh), then for each locale
# switches Windows' display language, restarts and runs the capture hook
# (capture-desktop-store-locale.sh). The session always ends with a rollback.
#
# Usage: scripts/dev/capture-desktop-store.sh [locale ...]
#   With no locales, every Microsoft listing locale with its own record (en-CA and fr-CA reuse
#   en-US's and fr-FR's captures, so they are never captured). Hold the win11 build lock first
#   (app_test_lock); the driver refuses to run without it.
#
# When: the seed dates each firing from the real clock, at its schedule's most recent time (8:00,
# 8:15 and 9:00 a.m. Toronto), so the cards read "Today" only on a weekday after 9:00 a.m. The
# driver pins the guest's clock to today at the time this run starts (--time), so the taskbar shows
# the same moment the seed uses, and every language shows that moment (D-125). This and the capture
# hook stop outside 9:05 a.m. to 5:55 p.m. on a weekday.
#
# Environment:
#   SHOTS_NODE_CONTAINER  required: the dev stack's Node container, which runs shots:prepare and
#                         publishes the web server the guest reaches through an SSH reverse tunnel
#   CAPTURE_MSIX          optional: the dev package to install; default the newest x64 one under
#                         .artifacts/windows-build (npm run package:desktop:dev)
#   WEBVIEW2_DEBUG_PORT   default 9222: the port the guest's WebView2 debug policy opens
#   CAPTURE_SCALE         default 200: the display scale every capture must report
#   WINDOWS_BUILD_TOOLS   default /development/windows-build-tools
set -euo pipefail

repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$repo"

: "${SHOTS_NODE_CONTAINER:?Set SHOTS_NODE_CONTAINER to the dev stack Node container (docker ps).}"
tools="${WINDOWS_BUILD_TOOLS:-/development/windows-build-tools}"
driver="$tools/vm/app-test/capture-locales.sh"
if [[ ! -x "$driver" ]]; then
    echo "capture-desktop-store: no $driver; set WINDOWS_BUILD_TOOLS to a windows-build-tools checkout that has it" >&2
    exit 1
fi

# The locales to capture: the arguments, or every listing locale with its own record.
if (($# > 0)); then
    locales=("$@")
else
    mapfile -t locales < <(node --import tsx -e "
        import { captureLocales } from './scripts/dev/store-demo-text.ts'
        console.log(captureLocales('store-assets/microsoft/listings.json').join('\n'))")
fi

# The pinned date is today, since the seed uses the real clock (see "When" above). The capture hook
# checks the hours again before each seed; checking here too saves a session that would fail them all.
today="$(TZ=America/Toronto date +%F)"
minutes=$((10#$(TZ=America/Toronto date +%H) * 60 + 10#$(TZ=America/Toronto date +%M)))
if (($(TZ=America/Toronto date +%u) > 5 || minutes < 9 * 60 + 5 || minutes > 17 * 60 + 55)); then
    echo "capture-desktop-store: capture on a weekday between 9:05 a.m. and 5:55 p.m., or the reminders read Yesterday" >&2
    exit 1
fi

# The host port the Node container publishes the web server's 5173 on; the capture hook forwards
# the guest's localhost:5173 there, so the app's origin stays http://localhost:5173.
mapping="$(docker port "$SHOTS_NODE_CONTAINER" 5173/tcp | head -1)"
SHOTS_WEB_PORT="${mapping##*:}"
if [[ ! "$SHOTS_WEB_PORT" =~ ^[0-9]+$ ]]; then
    echo "capture-desktop-store: $SHOTS_NODE_CONTAINER publishes no port for 5173 (docker port said: $mapping)" >&2
    exit 1
fi

export SHOTS_NODE_CONTAINER SHOTS_WEB_PORT CAPTURE_MSIX
export WEBVIEW2_DEBUG_PORT="${WEBVIEW2_DEBUG_PORT:-9222}"
export CAPTURE_SCALE="${CAPTURE_SCALE:-200}"

exec "$driver" \
    --setup scripts/dev/capture-desktop-store-setup.sh \
    --capture scripts/dev/capture-desktop-store-locale.sh \
    --date "$today" --time "$(TZ=America/Toronto date +%H:%M)" --out .artifacts/captures/microsoft \
    "${locales[@]}"
