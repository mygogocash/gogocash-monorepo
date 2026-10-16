#!/bin/zsh
# Usage: preview.sh <Comp>  → renders project/components/<Comp>/preview.html with tokens.css + bundle.css
# in light and dark, prints the card height and writes out/<Comp>-light.png and out/<Comp>-dark.png.
# Needs Google Chrome at its default macOS path (or set CHROME) and network access, so DM Sans loads.
set -e
KIT=${0:A:h}; DS=${DS_DIR:-$KIT/../../design-system/project}; C=$1
mkdir -p "$KIT/out"
F=$DS/components/$C/preview.html
[ -f "$F" ] || { echo "missing $F"; exit 1; }
head -1 "$F" | grep -q '^<!-- @dsCard' || echo "WARN: line 1 is not the @dsCard marker"
grep -nE '#[0-9a-fA-F]{3,8}\b' "$F" | grep -v '^1:' | head -5 | sed 's/^/WARN literal colour: /' || true
CH=${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}
command -v "$CH" >/dev/null 2>&1 || { print -u2 "Chrome not found at $CH (set CHROME=/path/to/chrome)"; exit 1 }
for TH in light dark; do
  BODY=$(tail -n +2 "$F" | sed "s#/_blob/3764bfac92012ea5feb0b28365d98fb1#file://$KIT/slip.jpg#g")
  # bundle.css starts with the DM Sans @import, which is only valid as the first rule of its own stylesheet.
  { echo "<!doctype html><html data-theme=\"$TH\"><head><meta charset=\"utf-8\"><style>"; cat $DS/tokens.css; echo "</style><style>"; cat $DS/components/bundle.css; echo "</style></head><body>"; echo "$BODY";
    echo '<script>window.addEventListener("load",function(){setTimeout(function(){var p=document.createElement("pre");p.id="h";p.textContent="H="+document.documentElement.scrollHeight+" W="+document.documentElement.scrollWidth;document.body.appendChild(p)},600)})</script></body></html>'; } > $KIT/out/$C-$TH.html
  H=$("$CH" --headless --disable-gpu --hide-scrollbars --virtual-time-budget=2500 --window-size=${PW:-900},100 --dump-dom "file://$KIT/out/$C-$TH.html" 2>/dev/null | grep -o 'H=[0-9]* W=[0-9]*' | tail -1)
  HH=$(echo $H | sed 's/H=\([0-9]*\).*/\1/')
  [[ -n $HH ]] || { print -u2 "could not read the card height from $KIT/out/$C-$TH.html"; exit 1 }
  rm -f "$KIT/out/$C-$TH.png"
  "$CH" --headless --disable-gpu --hide-scrollbars --virtual-time-budget=2500 --window-size=${PW:-900},$HH --screenshot="$KIT/out/$C-$TH.png" "file://$KIT/out/$C-$TH.html" >/dev/null 2>&1 || { print -u2 "Chrome failed to write $KIT/out/$C-$TH.png"; exit 1 }
  [[ -s "$KIT/out/$C-$TH.png" ]] || { print -u2 "screenshot not written: $KIT/out/$C-$TH.png"; exit 1 }
  echo "$C $TH $H png=$KIT/out/$C-$TH.png"
done
