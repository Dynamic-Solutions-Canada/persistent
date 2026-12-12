#!/usr/bin/env bash
# Guided capture of the Mac App Store screenshots (en-US) from the separate Persistent Demo macOS
# account, never the maintainer's own (scripts/dev/mac-demo-account.sh creates it). Three steps,
# described in store-assets/README.md ("Mac App Store"):
#
#   1. prepare  In the maintainer's account, from the repo: seeds the demo account through the dev
#               stack's shots:prepare and copies this script to /Users/Shared/persistent-shots.
#   2. capture  In the Persistent Demo account: /Users/Shared/persistent-shots/capture-mac-store.sh
#               capture. Points the installed Mac App Store build at the local dev server, then
#               prompts for each scenario, hides Terminal, counts down and saves the whole screen.
#   3. collect  Back in the maintainer's account: copies the captures into
#               store-assets/raw/mac/en-US/ and writes the listing images, cropped to 2560 x 1600
#               from the top right (the menu bar and flyout) with nothing composited or scaled,
#               into store-assets/apple/screenshots/mac/en-US/.
#
# The seed dates every firing from the real clock, so prepare refuses to run outside a weekday
# between 9:05 a.m. and 5:55 p.m. Toronto time (CAPTURE_ANY_TIME=1 overrides it for a rehearsal);
# earlier the cards read "Yesterday". Run capture straight after prepare.
#
# Environment (prepare): SHOTS_NODE_CONTAINER, default persistent-node-1; DOCKER, default docker
# on PATH or ~/.docker/bin/docker.
set -euo pipefail

shots=/Users/Shared/persistent-shots
demo_user=persistentdemo
dev_server=http://localhost:22750
bundle=ca.dynamicsolutions.persistent
settings_dir="$HOME/Library/Containers/$bundle/Data/Library/Application Support/Persistent"

# id, instruction: the README's scenario list in carousel order. Do not press Done, save or send.
scenarios=(
    "01-current|Open the flyout from the menu bar on Current: the plants, puppy and part-done morning checklist."
    "02-checklist|Open \"Get out the door\" in its reading dialog. Do not tick items or press Done."
    "03-editor|Edit \"Take vitamin D\" so the medicine name, the 1000 IU dose and Save show. Do not save."
    "04-notes|Notes, showing \"Trip packing\"."
    "05-assigned|Assigned by me, showing the completed parcel pickup."
)

toronto_window_ok() {
    local day hm
    day="$(TZ=America/Toronto date +%u)"
    hm="$(TZ=America/Toronto date +%H%M)"
    ((day <= 5 && 10#$hm >= 905 && 10#$hm <= 1755))
}

prepare() {
    local repo docker container
    repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
    if [[ "$USER" == "$demo_user" ]]; then
        echo "capture-mac-store: run prepare from your own account, in the repository." >&2
        exit 1
    fi
    if [[ "${CAPTURE_ANY_TIME:-}" != 1 ]] && ! toronto_window_ok; then
        echo "capture-mac-store: seed on a weekday between 9:05 a.m. and 5:55 p.m. Toronto time, or the cards read \"Yesterday\" (CAPTURE_ANY_TIME=1 for a rehearsal)." >&2
        exit 1
    fi
    [[ -d "$shots" ]] || { echo "capture-mac-store: $shots is missing; run sudo scripts/dev/mac-demo-account.sh first." >&2; exit 1; }
    docker="${DOCKER:-$(command -v docker || echo "$HOME/.docker/bin/docker")}"
    container="${SHOTS_NODE_CONTAINER:-persistent-node-1}"
    curl -fsS -o /dev/null "$dev_server/api/auth/config" || { echo "capture-mac-store: the dev server at $dev_server is not answering; start the dev stack." >&2; exit 1; }

    "$docker" exec -w /workspace "$container" npm run --silent shots:prepare -- --email=demo@example.test --locale=en-US
    find "$shots" -maxdepth 1 -name '*.png' -user "$(id -un)" -delete 2>/dev/null || true
    install -m 755 "$repo/scripts/dev/capture-mac-store.sh" "$shots/capture-mac-store.sh"
    echo
    echo "Seeded. Now switch to Persistent Demo and run:"
    echo "  $shots/capture-mac-store.sh capture"
}

# Sets the installed app's server to the dev server, keeping its other settings.
point_app_at_dev_server() {
    if [[ ! -d "$settings_dir" ]]; then
        # The sandbox container only exists after a first launch; never create it by hand.
        open -b "$bundle"
        sleep 6
        osascript -e "tell application id \"$bundle\" to quit" >/dev/null 2>&1 || true
        sleep 2
    fi
    [[ -d "$settings_dir" ]] || { echo "capture-mac-store: Persistent did not create its settings folder." >&2; exit 1; }
    SETTINGS="$settings_dir/settings.json" SERVER="$dev_server" osascript -l JavaScript -e '
        ObjC.import("Foundation")
        const env = $.NSProcessInfo.processInfo.environment
        const file = ObjC.unwrap(env.objectForKey("SETTINGS"))
        const text = $.NSString.stringWithContentsOfFileEncodingError(file, $.NSUTF8StringEncoding, null)
        const settings = text.isNil() ? {} : JSON.parse(ObjC.unwrap(text))
        settings.server = ObjC.unwrap(env.objectForKey("SERVER"))
        $(JSON.stringify(settings, null, 2)).writeToFileAtomicallyEncodingError(file, true, $.NSUTF8StringEncoding, null)
    ' >/dev/null
}

capture() {
    if [[ "$USER" != "$demo_user" ]]; then
        echo "capture-mac-store: run capture in the Persistent Demo account ($demo_user), not $USER." >&2
        exit 1
    fi
    [[ -w "$shots" ]] || { echo "capture-mac-store: cannot write to $shots." >&2; exit 1; }

    osascript -e 'tell application "System Events" to tell appearance preferences to set dark mode to true'
    osascript -e "tell application id \"$bundle\" to quit" >/dev/null 2>&1 || true
    point_app_at_dev_server
    open -b "$bundle"

    cat <<'EOF'

Persistent is starting against the local dev server. In its flyout (menu bar icon):
  - Sign in as demo@example.test. The sign-in page shows the development code.
  - Allow notifications if macOS asks, then turn on Do Not Disturb (Control Center >
    Focus) so the demo reminders' notifications stay out of the captures.
  - Settings: theme Enjoy Dark, doodles off; leave language and formatting on the device setting.
  - Dismiss any announcement and the native-app promotion.
Never use a personal account here.
EOF
    read -r -p "Press Return when that is done. " _

    local entry id text answer
    for entry in "${scenarios[@]}"; do
        id="${entry%%|*}"
        text="${entry#*|}"
        while :; do
            echo
            echo "[$id] $text"
            read -r -p "Return to capture (Terminal hides; 8 seconds to set the screen), s to skip: " answer
            [[ "$answer" == s ]] && break
            osascript -e 'tell application "System Events" to set visible of (first process whose frontmost is true) to false'
            for n in 8 7 6 5 4 3 2 1; do printf '%s ' "$n"; sleep 1; done
            screencapture -x "$shots/$id.png"
            afplay /System/Library/Sounds/Tink.aiff &
            osascript -e 'tell application "Terminal" to activate' >/dev/null 2>&1 || true
            echo
            open -g "$shots/$id.png" 2>/dev/null || true
            read -r -p "Saved $id.png. Keep it? [Y/n] " answer
            [[ "$answer" == [nN]* ]] || break
        done
    done
    echo
    echo "Done. Switch back to your own account and run: scripts/dev/capture-mac-store.sh collect"
}

# App Store Connect rejects images with an alpha channel, and screencapture always writes one.
# Redraws the (opaque) capture into an RGB context with the same colour profile, so the pixels are
# unchanged, and rewrites the PNG in place.
flatten() {
    FILE="$1" osascript -l JavaScript -e '
        ObjC.import("Foundation"); ObjC.import("CoreGraphics"); ObjC.import("ImageIO")
        const url = $.NSURL.fileURLWithPath($.NSProcessInfo.processInfo.environment.objectForKey("FILE"))
        const image = $.CGImageSourceCreateImageAtIndex($.CGImageSourceCreateWithURL(url, null), 0, null)
        const w = $.CGImageGetWidth(image), h = $.CGImageGetHeight(image)
        const context = $.CGBitmapContextCreate(null, w, h, 8, 0, $.CGImageGetColorSpace(image), 5) // kCGImageAlphaNoneSkipLast
        $.CGContextDrawImage(context, $.CGRectMake(0, 0, w, h), image)
        const destination = $.CGImageDestinationCreateWithURL(url, $("public.png"), 1, null)
        $.CGImageDestinationAddImage(destination, $.CGBitmapContextCreateImage(context), null)
        if (!$.CGImageDestinationFinalize(destination)) throw new Error("could not write the PNG")
    ' >/dev/null
    [[ "$(sips -g hasAlpha "$1" | awk '/hasAlpha/ {print $2}')" == no ]]
}

collect() {
    local repo raw out file id w h
    repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
    raw="$repo/store-assets/raw/mac/en-US"
    out="$repo/store-assets/apple/screenshots/mac/en-US"
    mkdir -p "$raw" "$out"
    shopt -s nullglob
    local files=("$shots"/[0-9][0-9]-*.png)
    ((${#files[@]})) || { echo "capture-mac-store: no captures in $shots." >&2; exit 1; }
    for file in "${files[@]}"; do
        id="$(basename "$file" .png)"
        w="$(sips -g pixelWidth "$file" | awk '/pixelWidth/ {print $2}')"
        h="$(sips -g pixelHeight "$file" | awk '/pixelHeight/ {print $2}')"
        if [[ "$w" != 2880 || "$h" != 1800 ]]; then
            echo "  $id: ${w}x${h}, expected 2880x1800 (a Retina display at its default scaling); skipped" >&2
            continue
        fi
        cp "$file" "$raw/$id.png"
        # Top right 2560 x 1600 (1280 x 800 points, an App Store size): the menu bar and flyout.
        sips -c 1600 2560 --cropOffset 0 320 "$file" --out "$out/$id-dark.png" >/dev/null
        flatten "$out/$id-dark.png"
        echo "  $id: raw/mac/en-US/$id.png -> apple/screenshots/mac/en-US/$id-dark.png (2560x1600)"
    done
    echo "Inspect every image before uploading: clipped dialogs, personal data, \"Yesterday\" dates, stray notifications."
}

case "${1:-}" in
    prepare) prepare ;;
    capture) capture ;;
    collect) collect ;;
    *) echo "Usage: $0 prepare | capture | collect   (store-assets/README.md, \"Mac App Store\")" >&2; exit 2 ;;
esac
