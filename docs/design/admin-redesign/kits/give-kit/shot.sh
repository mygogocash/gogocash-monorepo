#!/bin/zsh
# Usage: shot.sh <board.dc.html> <name> [view-json]
#   view-json: {"props":{...},"state":{...}} applied before renderVals (default {}).
# Writes out/<name>.html and out/<name>.png (1120 wide, full height) and prints docH.
# Needs Google Chrome at its default macOS path, or set CHROME to another binary.
set -e
KIT=${0:A:h}
BOARD=$1; NAME=$2; VIEW=${3:-'{}'}
CH=${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}
command -v "$CH" >/dev/null 2>&1 || { print -u2 "Chrome not found at $CH (set CHROME=/path/to/chrome)"; exit 1 }
mkdir -p "$KIT/out"
node "$KIT/render_any.js" "$BOARD" "$VIEW" "$KIT/out/$NAME.html"
H=$("$CH" --headless --disable-gpu --hide-scrollbars --virtual-time-budget=3000 --window-size=1120,100 --dump-dom "file://$KIT/out/$NAME.html" 2>/dev/null | grep -o 'docH=[0-9]*' | tail -1 | cut -d= -f2)
[[ -n $H ]] || { print -u2 "could not read docH from $KIT/out/$NAME.html"; exit 1 }
rm -f "$KIT/out/$NAME.png"
"$CH" --headless --disable-gpu --hide-scrollbars --virtual-time-budget=3000 --window-size=1120,$H --screenshot="$KIT/out/$NAME.png" "file://$KIT/out/$NAME.html" >/dev/null 2>&1 || { print -u2 "Chrome failed to write $KIT/out/$NAME.png"; exit 1 }
[[ -s "$KIT/out/$NAME.png" ]] || { print -u2 "screenshot not written: $KIT/out/$NAME.png"; exit 1 }
echo "docH=$H png=$KIT/out/$NAME.png"
