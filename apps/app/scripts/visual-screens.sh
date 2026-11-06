#!/usr/bin/env bash
# Customer web screenshot checks (#3358) on this machine, rendered the way the
# advisory preview lane renders them: on Linux, in the Playwright image that
# matches package-lock.json.
#
#   apps/app/scripts/visual-screens.sh check    # compare with the committed baselines
#   apps/app/scripts/visual-screens.sh update   # rewrite the ones that changed
#
# Needs Docker. The web export takes the app-web-preview target's literal
# EXPO_PUBLIC_* args from docker-bake.hcl, with two exceptions: the API URL is a
# dead loopback port (the spec answers every API call itself, and nothing here
# may reach a shared environment) and the frontend URL is the local server.
# Extra arguments go to `playwright test` unchanged, for example
#   apps/app/scripts/visual-screens.sh check --grep "VIS-01 home|VIS-04"
set -euo pipefail

mode="${1:-check}"
case "$mode" in
  check) snapshots=none ;;
  update) snapshots=changed ;;
  *)
    echo "usage: $0 check|update [playwright args]" >&2
    exit 2
    ;;
esac
shift || true

app_dir="$(cd "$(dirname "$0")/.." && pwd)"
repo_root="$(cd "$app_dir/../.." && pwd)"
version="$(node -p 'require(process.argv[1]).version' "$repo_root/node_modules/@playwright/test/package.json")"
image="mcr.microsoft.com/playwright:v${version}-noble"
# Inside the repo (test-results/ is gitignored), because Docker on a Mac only
# sees folders it shares with its VM, and the home folder is the one it shares.
work="$app_dir/test-results/visual-screens"
rm -rf "$work"
mkdir -p "$work"

# The image's ARG defaults first, then the preview target's args over them, the
# order the real build applies them in. Secret-backed `${...}` args stay unset.
while IFS= read -r assignment; do
  export "${assignment?}"
done < <(
  sed -nE 's/^ARG (EXPO_PUBLIC_[A-Z0-9_]+)=([^[:space:]]*)[[:space:]]*$/\1=\2/p' "$app_dir/Dockerfile.web.depot"
  awk '/^target "app-web-preview"/ { inside = 1 } inside && /^}/ { exit } inside' "$repo_root/docker-bake.hcl" |
    sed -nE 's/^[[:space:]]+(EXPO_PUBLIC_[A-Z0-9_]+)[[:space:]]+=[[:space:]]+"([^$"]*)"[[:space:]]*$/\1=\2/p'
)
export EXPO_PUBLIC_API_URL="http://127.0.0.1:18089"
export EXPO_PUBLIC_FRONTEND_URL="http://127.0.0.1:3158"
export NODE_OPTIONS="--max-old-space-size=4096"

echo "Exporting the customer web bundle (preview flags, API on a dead loopback port)..."
(cd "$app_dir" && WEB_EXPORT_DIR="$work/dist" npm run export:web > "$work/export.log" 2>&1) || {
  tail -40 "$work/export.log" >&2
  exit 1
}

# nginx serves `$uri`, then `$uri.html`, then the app shell (nginx.conf.template).
cat > "$work/serve.mjs" <<'SERVE'
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
const root = path.resolve(process.argv[2]);
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".ttf": "font/ttf",
  ".woff2": "font/woff2", ".ico": "image/x-icon", ".webp": "image/webp", ".jpg": "image/jpeg" };
const pick = (urlPath) => {
  const target = path.join(root, path.normalize(decodeURIComponent(urlPath.split("?")[0])));
  if (!target.startsWith(root)) return path.join(root, "index.html");
  if (fs.existsSync(target) && fs.statSync(target).isFile()) return target;
  if (fs.existsSync(`${target}.html`)) return `${target}.html`;
  return path.join(root, "index.html");
};
http.createServer((req, res) => {
  const file = pick(req.url ?? "/");
  res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
}).listen(3158, "127.0.0.1");
SERVE

# A quoted heredoc: nothing is pasted into run.sh. The folders and the snapshot
# mode reach it as environment variables, and the extra arguments as its own
# arguments ("$@"), so a --grep pattern with a space or a | stays one argument.
cat > "$work/run.sh" <<'RUN'
set -euo pipefail
node "$VISUAL_WORK/serve.mjs" "$VISUAL_WORK/dist" &
for _ in $(seq 1 50); do
  node -e 'fetch("http://127.0.0.1:3158/env-manifest.json").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' && break
  sleep 0.2
done
cd "$VISUAL_APP_DIR"
MOBILE_PLAYWRIGHT_NO_SERVER=1 MOBILE_PLAYWRIGHT_BASE_URL=http://127.0.0.1:3158 \
  "$VISUAL_REPO_ROOT/node_modules/.bin/playwright" test e2e/visual-screens.spec.ts \
  --project=visual-desktop --project=visual-mobile --reporter=list \
  --output="$VISUAL_WORK/test-results" --update-snapshots="$VISUAL_SNAPSHOTS" "$@"
RUN

echo "Running the checks in $image..."
status=0
docker run --rm --init --ipc=host -v "$repo_root:$repo_root" \
  -e "VISUAL_WORK=$work" -e "VISUAL_APP_DIR=$app_dir" -e "VISUAL_REPO_ROOT=$repo_root" \
  -e "VISUAL_SNAPSHOTS=$snapshots" \
  "$image" bash "$work/run.sh" "$@" || status=$?
if [ "$status" -ne 0 ]; then
  echo "Expected, actual and diff images: $work/test-results" >&2
else
  rm -rf "$work"
fi
exit "$status"
