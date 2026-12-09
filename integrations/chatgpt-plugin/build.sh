#!/usr/bin/env bash
# Build the ChatGPT plugin ZIP for upload at platform.openai.com/plugins
# (store-assets/chatgpt/listing.md). The icon comes from the web app's own
# public icon, so the package never carries a second copy to drift.
#
# Usage: integrations/chatgpt-plugin/build.sh [output.zip]
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
output="${1:-$repo/tmp/persistent-chatgpt-plugin.zip}"
# zip runs inside the stage directory, so a relative path must be made absolute first.
case "$output" in
  /*) ;;
  *) output="$PWD/$output" ;;
esac

if grep -q 'REPLACE_WITH_DEMO_VIDEO_URL' "$here/plugin.json"; then
  echo "Set review.demo_recording_url in plugin.json before building." >&2
  exit 1
fi

stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT

cp "$here/plugin.json" "$here/mcp.json" "$stage/"
cp -r "$here/skills" "$stage/skills"
mkdir -p "$stage/assets"
cp "$repo/apps/web/public/icon-512.png" "$stage/assets/icon.png"

mkdir -p "$(dirname "$output")"
rm -f "$output"
# Python's zipfile module, so the build needs no separate zip tool.
(cd "$stage" && python3 -m zipfile -c "$output" plugin.json mcp.json skills assets)
echo "Built $output"
