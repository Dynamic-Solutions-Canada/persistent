# Per-language capture hook for windows-build-tools' vm/app-test/capture-locales.sh, started by
# scripts/dev/capture-desktop-store.sh. Run in a fresh bash with set -Eeuo pipefail and the app_test_*
# helpers, with LOCALE and CAPTURE_OUT set, after the driver switched Windows to LOCALE, restarted the
# guest, pinned the clock and prepared the 200% desktop. Any failing command fails only this language;
# the steps that can fail also end it explicitly with `|| exit 1`.
#
# Every language shares one session, so this resets what the previous one left: it reseeds the demo
# account with this locale's sample data, clears the guest's output folder (the guest script), and
# restarts the app with the local origin, signed in to the demo account, in Enjoy Dark with no
# language or format override (capture-desktop-store.ps1). The guest restart has already dropped the
# previous language's tunnel, so it opens its own.
#
# Writes the four captures and sidecars to store-assets/raw/microsoft/<locale>/, and each view's
# page text (for the localization checks, not committed) to "$CAPTURE_OUT/$LOCALE".

# Stop unless the real clock, which the seed dates firings from, is a weekday between 9:05 a.m. and
# 5:55 p.m. Toronto time, the hours in which every seeded firing is today's (capture-desktop-store.sh).
check_capture_time() {
    local day minutes
    day="$(TZ=America/Toronto date +%u)"
    minutes=$((10#$(TZ=America/Toronto date +%H) * 60 + 10#$(TZ=America/Toronto date +%M)))
    if ((day > 5 || minutes < 9 * 60 + 5 || minutes > 17 * 60 + 55)); then
        log "$LOCALE: it is $(TZ=America/Toronto date '+%a %-I:%M %p'); capture on a weekday between 9:05 a.m. and 5:55 p.m., or the reminders read Yesterday"
        return 1
    fi
}

# Forward the guest's localhost:5173 to the dev stack's web server on this machine, for as long as
# this language runs. Sets tunnel_pid; the EXIT trap below closes it.
open_tunnel() {
    ssh "${APP_TEST_OPTS[@]}" -p "$APP_TEST_PORT" -N -o ExitOnForwardFailure=yes \
        -R "127.0.0.1:5173:127.0.0.1:$SHOTS_WEB_PORT" "$APP_TEST_USER@127.0.0.1" &
    tunnel_pid=$!
    sleep 3
    if ! kill -0 "$tunnel_pid" 2>/dev/null; then
        log "$LOCALE: the reverse tunnel to the web server did not open"
        return 1
    fi
}

# Write the guest script's inputs for this locale to $1, from the fixture shots:prepare just wrote.
write_inputs() {
    node -e "
        const fs = require('node:fs')
        const [locale, port, scale, file] = process.argv.slice(1)
        const fixture = JSON.parse(fs.readFileSync('store-assets/fixture.json', 'utf8'))
        const text = JSON.parse(fs.readFileSync('store-assets/demo-text.json', 'utf8')).locales[locale]
        if (fixture.locale !== locale) throw new Error('fixture.json is for ' + fixture.locale + ', not ' + locale)
        // Ids by the locale's own titles, since the seed writes them in that language.
        const id = (title) => {
            const found = fixture.reminders.find((reminder) => reminder.title === title)
            if (!found) throw new Error('No ' + title + ' in fixture.json')
            return found.id
        }
        fs.writeFileSync(file, JSON.stringify({
            locale,
            serverUrl: 'http://localhost:5173',
            demoEmail: 'demo@example.test',
            debugPort: Number(port),
            scale: Number(scale),
            hour12: locale === 'en-US',
            reminders: { outTheDoor: id(text.outTheDoor.title), vitamin: id(text.vitamin.title) },
        }))
    " "$LOCALE" "${WEBVIEW2_DEBUG_PORT:-9222}" "${CAPTURE_SCALE:-200}" "$1"
}

check_capture_time || exit 1

tunnel_pid=
capture_inputs="$CAPTURE_OUT/$LOCALE/capture-inputs.json"
trap '[[ -n "$tunnel_pid" ]] && kill "$tunnel_pid" 2>/dev/null; true' EXIT
open_tunnel || exit 1

# Seed first: the app shows whatever the account holds when the guest script reloads it.
docker exec -w /workspace "$SHOTS_NODE_CONTAINER" \
    npm run shots:prepare -- --email=demo@example.test "--locale=$LOCALE" || exit 1

write_inputs "$capture_inputs" || exit 1
app_test_put "$capture_inputs" capture-inputs.json || exit 1
capture_result="$(app_test_ui 'C:\apptest\capture-desktop-store.ps1' | tr -d '\r')" || exit 1
echo "$capture_result" | tail -4
if ! grep -q "^captured: $LOCALE " <<<"$capture_result"; then
    log "$LOCALE: the guest script did not finish"
    exit 1
fi

# Copy the four captures and sidecars into the locale's raw folder, and the page text beside the
# driver's own look at the screen.
raw="store-assets/raw/microsoft/$LOCALE"
mkdir -p "$raw"
for name in 01-current-dark 02-checklist-dark 03-medication-dark 04-assigned-dark; do
    app_test_get "out/$LOCALE/$name.png" "$raw/" || exit 1
    app_test_get "out/$LOCALE/$name.json" "$raw/" || exit 1
    app_test_get "out/$LOCALE/$name.text.txt" "$CAPTURE_OUT/$LOCALE/" || exit 1
done
