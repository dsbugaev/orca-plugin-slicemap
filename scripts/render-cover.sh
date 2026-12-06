#!/bin/sh
# Renders scripts/cover.html to assets/cover.png (1600x1000) with headless Chrome. Run: sh scripts/render-cover.sh
# Put a panel screenshot at scripts/panel.png first to show it on the right.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
chrome="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
profile=$(mktemp -d)
trap 'rm -rf "$profile"' EXIT
"$chrome" --headless=new --mute-audio --disable-gpu --hide-scrollbars --no-first-run \
  --user-data-dir="$profile" --window-size=1600,1000 --virtual-time-budget=2000 \
  --screenshot="$here/../assets/cover.png" "file://$here/cover.html" >/dev/null 2>&1
echo "assets/cover.png"
