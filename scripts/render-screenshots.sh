#!/bin/sh
# Renders the listing screenshots (assets/screenshots/*.png, 1600x1000) from panel shots of the
# check scenarios, which Orca draws while its window is hidden:
#   orca plugin shot . --scenario release-two-maps --theme light --width 340 --out <dir>/release-light.png
# (release-light and release-dark come from release-two-maps, which shows the Map choice; the
# other files from the scenario of the same name.)
# Needed in <dir>: release-light, release-dark, not-connected-light, choose-project-light,
# error-workspace-unavailable-light, error-workspace-unavailable-dark (all .png).
# Run: sh scripts/render-screenshots.sh <dir>
set -eu
here=$(cd "$(dirname "$0")" && pwd)
shots=$(cd "$1" && pwd)
chrome="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
mkdir -p "$here/../assets/screenshots"
render() {
  profile=$(mktemp -d)
  query=$(python3 -I -c 'import sys, urllib.parse as u; print(u.urlencode({"title": sys.argv[1], "text": sys.argv[2], "a": sys.argv[3], **({"b": sys.argv[4]} if len(sys.argv) > 4 and sys.argv[4] else {})}))' "$2" "$3" "$4" "${5:-}")
  "$chrome" --headless=new --mute-audio --disable-gpu --hide-scrollbars --no-first-run --allow-file-access-from-files \
    --user-data-dir="$profile" --window-size=1600,1000 --virtual-time-budget=2000 \
    --screenshot="$here/../assets/screenshots/$1.png" "file://$here/screenshot.html?$query" >/dev/null 2>&1
  rm -rf "$profile"
  echo "assets/screenshots/$1.png"
}
render release "Your release, by stage." "The next story with its criteria and estimate, releases with stories and the backlog, one map at a time. Light and dark follow Orca." "file://$shots/release-light.png" "file://$shots/release-dark.png"
render connect "Sign in through the browser." "No keys to paste. Pick the Slicemap project for an Orca project, or let .slicemap.json link it." "file://$shots/not-connected-light.png" "file://$shots/choose-project-light.png"
render errors "Every problem names its fix." "A lost workspace, a revoked grant or an unreachable server comes with the action that fixes it." "file://$shots/error-workspace-unavailable-light.png" "file://$shots/error-workspace-unavailable-dark.png"
