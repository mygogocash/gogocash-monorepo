#!/usr/bin/env bash
#
# railway-acceptance.sh — cross-phase production-readiness acceptance checks for
# the GoGoCash Railway migration. Runs a sequence of read-only HTTP probes
# against the deployed services and prints PASS/FAIL per check. Exit code is
# non-zero if ANY check fails, so it doubles as a CI gate.
#
# Usage:
#   ./scripts/railway-acceptance.sh
#   API_URL=https://gogocash-api-production.up.railway.app \
#   ADMIN_URL=https://gogocash-admin-production.up.railway.app \
#     ./scripts/railway-acceptance.sh
#
# Staging custom domains (opt-in — leave unset on preview/prod smokes):
#   STAGING_API_URL=https://api-staging.gogocash.co \
#   STAGING_ADMIN_URL=https://admin-staging.gogocash.co \
#     ./scripts/railway-acceptance.sh
#
# Optional (enables the cron force-trigger / break-glass check, D2):
#   ADMIN_JWT=<a valid admin Bearer token>   ./scripts/railway-acceptance.sh
#
# Optional admin login probes. A2a (the forwarder refusal probe) runs only with
# ADMIN_FORWARDER_PROBE=1 and sends a fixed dummy body. A2b signs in and needs
# ADMIN_EMAIL and ADMIN_PASSWORD plus the Access config below:
#   ADMIN_FORWARDER_PROBE=1 ./scripts/railway-acceptance.sh
#   ADMIN_EMAIL=... ADMIN_PASSWORD=... ./scripts/railway-acceptance.sh
#
# Optional authenticated customer data probe:
#   CUSTOMER_JWT=<a valid customer Bearer token> ./scripts/railway-acceptance.sh
#
# Optional Cloudflare Access service token. Admin custom domains enforce Access
# at the edge. With the token, /signin must return 200 (proves the Next app).
# Without it, a 302 to cloudflareaccess.com is PASS — the host is up and gated
# (#2148). A configured token that still 302s is FAIL.
#   CF_ACCESS_CLIENT_ID=... CF_ACCESS_CLIENT_SECRET=... \
#     ./scripts/railway-acceptance.sh
# Values are fed to curl via a stdin config, never argv, and never printed.
#
# This script is read-only against platform DATA. It performs HTTP GETs, with
# two exceptions. A2a (only with ADMIN_FORWARDER_PROBE=1) POSTs a fixed dummy
# login body to the API, which refuses it at AdminForwarderGuard, so nothing is
# written. A2b (only with ADMIN_EMAIL and ADMIN_PASSWORD) signs in through the
# admin host, which writes only a session record. The admin /tasks/* routes it
# can call are idempotent re-syncs (guarded by add_point/conversion_status
# idempotency in the controller).

set -uo pipefail

API_URL="${API_URL:-https://gogocash-api-production.up.railway.app}"
ADMIN_URL="${ADMIN_URL:-https://gogocash-admin-production.up.railway.app}"
# Empty by default so preview/production smokes do not ping staging DNS.
# Set explicitly when validating the staging custom-domain cutover.
STAGING_API_URL="${STAGING_API_URL:-}"
STAGING_ADMIN_URL="${STAGING_ADMIN_URL:-}"
ADMIN_JWT="${ADMIN_JWT:-}"
CUSTOMER_JWT="${CUSTOMER_JWT:-}"
CONNECT_TIMEOUT="${CONNECT_TIMEOUT:-10}"
MAX_TIME="${MAX_TIME:-30}"

# Cross-environment API-host guard (#646). Once a front-end has been rebuilt
# with the build-time env manifest (see ENV_MANIFEST_PATH below) the guard reads
# that instead and FOREIGN_API_HOSTS is not consulted at all. It remains the
# input for the legacy bundle-substring fallback used on deploys that predate the
# manifest. FOREIGN_API_HOSTS is an EXPLICIT,
# per-environment list (space- or comma-separated) of API hosts that belong to
# OTHER environments. The smoke workflows set it per env from values that
# already exist in the repo (docs/railway-env-matrix.md, docs/RECOVERY.md):
#   staging smoke     -> FOREIGN_API_HOSTS="api.gogocash.co"
#   production smoke  -> FOREIGN_API_HOSTS="api-staging.gogocash.co"
# Empty (the default) leaves the guard inert and preserves the prior warn-only
# behavior. The "expected" host for this env is derived from $API_URL below.
FOREIGN_API_HOSTS="${FOREIGN_API_HOSTS:-}"
# Production-only compatibility probes. Web/admin aliases must redirect to the
# canonical hostname; the API alias stays direct until supported old app
# versions stop using it. Preview leaves all three empty.
LEGACY_APP_URL="${LEGACY_APP_URL:-}"
LEGACY_ADMIN_URL="${LEGACY_ADMIN_URL:-}"
LEGACY_API_URL="${LEGACY_API_URL:-}"
# Cloudflare Access service token (optional). The Access applications on the
# admin custom domains enforce at the edge, so admin-host probes must present
# the CF-Access-Client credentials or they receive the Access login 302. The
# credentials are handed to curl through a stdin config (--config -), never
# argv, and never printed; unset keeps every probe byte-identical to before.
CF_ACCESS_CLIENT_ID="${CF_ACCESS_CLIENT_ID:-}"
CF_ACCESS_CLIENT_SECRET="${CF_ACCESS_CLIENT_SECRET:-}"
ACCESS_CURL_CONFIG=""
if [ -n "$CF_ACCESS_CLIENT_ID" ] && [ -n "$CF_ACCESS_CLIENT_SECRET" ]; then
  ACCESS_CURL_CONFIG="$(printf 'header = "CF-Access-Client-Id: %s"\nheader = "CF-Access-Client-Secret: %s"\n' \
    "$CF_ACCESS_CLIENT_ID" "$CF_ACCESS_CLIENT_SECRET")"
fi
# Bounds for how much of each front-end we fetch when hunting for an inlined API
# host (the literal usually lives in a JS chunk, not the root HTML). Kept small
# so the guard stays fast and can never hang a smoke run.
FRONTEND_MAX_SCRIPTS="${FRONTEND_MAX_SCRIPTS:-6}"
# The Expo web bundle is ~10.5 MB and the inlined API host sits ~760 KB in, so
# this must comfortably exceed the offset we care about. It is a safety bound on
# a runaway download, NOT a sampling window.
FRONTEND_MAX_ASSET_BYTES="${FRONTEND_MAX_ASSET_BYTES:-12000000}"
ASSET_MAX_TIME="${ASSET_MAX_TIME:-45}"
# Below this much harvested content we assume the fetch itself failed and stay in
# WARN (ambiguous). Above it we have a real bundle, so a missing expected host is
# a genuine misconfiguration and fails closed. The root HTML alone is a few KB.
FRONTEND_MIN_HARVEST_BYTES="${FRONTEND_MIN_HARVEST_BYTES:-50000}"

# Build-time env manifest served by each front-end (#646). Written into public/
# at build time by apps/app/scripts/webEnvManifest.mjs and
# apps/admin/scripts/envManifest.mjs, so it states which API host the DEPLOYED
# artifact was actually built against. When present it replaces the bundle-grep
# heuristic entirely — exact host comparison, no substring guessing.
ENV_MANIFEST_PATH="${ENV_MANIFEST_PATH:-env-manifest.json}"
ENV_MANIFEST_SCHEMA="gogocash.env-manifest/1"
# Set to 1 once BOTH front-ends have been deployed with a manifest, to make its
# absence release-blocking instead of falling back to the heuristic.
REQUIRE_ENV_MANIFEST="${REQUIRE_ENV_MANIFEST:-0}"

PASS_COUNT=0
FAIL_COUNT=0
WARN_COUNT=0

c_green() { printf '\033[0;32m%s\033[0m' "$1"; }
c_red()   { printf '\033[0;31m%s\033[0m' "$1"; }
c_yellow(){ printf '\033[0;33m%s\033[0m' "$1"; }
c_dim()   { printf '\033[2m%s\033[0m' "$1"; }

# Temp files for the A2 probes. Every exit path removes them, including Ctrl-C
# and SIGTERM, so a request body or cookie jar never outlives the run.
a2a_body=""
a2b_jar=""
cleanup() {
  if [ -n "$a2a_body" ]; then rm -f "$a2a_body"; a2a_body=""; fi
  if [ -n "$a2b_jar" ]; then rm -f "$a2b_jar"; a2b_jar=""; fi
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM

pass() {
  PASS_COUNT=$((PASS_COUNT + 1))
  printf '[%s] %s\n' "$(c_green PASS)" "$1"
  [ -n "${2:-}" ] && printf '       %s\n' "$(c_dim "$2")"
  return 0
}

fail() {
  FAIL_COUNT=$((FAIL_COUNT + 1))
  printf '[%s] %s\n' "$(c_red FAIL)" "$1"
  [ -n "${2:-}" ] && printf '       %s\n' "$(c_dim "$2")"
  return 0
}

warn() {
  WARN_COUNT=$((WARN_COUNT + 1))
  printf '[%s] %s\n' "$(c_yellow WARN)" "$1"
  [ -n "${2:-}" ] && printf '       %s\n' "$(c_dim "$2")"
  return 0
}

# Half-configured CF Access credentials would silently drop the headers and
# leave the admin probes failing behind the Access login with no diagnosis.
if { [ -n "$CF_ACCESS_CLIENT_ID" ] || [ -n "$CF_ACCESS_CLIENT_SECRET" ]; } \
   && { [ -z "$CF_ACCESS_CLIENT_ID" ] || [ -z "$CF_ACCESS_CLIENT_SECRET" ]; }; then
  warn "CF Access service token is partially configured" \
       "set BOTH CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET; admin-host probes will fail behind Access"
fi

# http_status <url> [curl-config] — the optional config (CF Access credentials)
# is fed via `--config -` on stdin so secret values never appear in argv; an
# empty config is a no-op directive stream and keeps the probe identical to a
# plain curl. NOTE: curl drains the config stream before it exits, so this
# pipeline has no early-exit producer and cannot SIGPIPE.
http_status() {
  local _cfg="${2:-}"
  printf '%s' "$_cfg" | curl -s -o /dev/null -w '%{http_code}' --config - \
    --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
    "$1" 2>/dev/null || echo "000"
}

# Same as http_status, plus the Location target (tab-separated). Needed to tell
# an Access login 302 from any other redirect. Credentials stay on stdin.
http_status_redirect() {
  local _cfg="${2:-}"
  printf '%s' "$_cfg" | curl -s -o /dev/null -w '%{http_code}\t%{redirect_url}' --config - \
    --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
    "$1" 2>/dev/null || echo "000"
}

http_body() {
  local _cfg="${2:-}"
  printf '%s' "$_cfg" | curl -s --config - --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
    "$1" 2>/dev/null || true
}

customer_http_status() {
  printf 'header = "Authorization: Bearer %s"\n' "$CUSTOMER_JWT" \
    | curl -s -o /dev/null -w '%{http_code}' --config - \
        --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
        "$1" 2>/dev/null || echo "000"
}

customer_http_body() {
  printf 'header = "Authorization: Bearer %s"\n' "$CUSTOMER_JWT" \
    | curl -s --config - \
        --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
        "$1" 2>/dev/null || true
}

# url_host <url> — bare hostname (strip scheme, path, port, query, fragment).
url_host() {
  printf '%s' "$1" | sed -E 's#^[a-zA-Z][a-zA-Z0-9+.-]*://##; s#[/:?#].*$##'
}

# frontend_assets <base-url> — echo the served root HTML plus a bounded set of
# the first-party JS bundles it references. Build-time inlined *_API_URL values
# almost always live in a JS chunk rather than the root HTML, so scanning the
# HTML alone (the old heuristic) would miss them. Best-effort: any fetch error
# simply contributes nothing and never aborts the script.
frontend_assets() {
  local base="$1" cfg="${2:-}" html js_url
  html="$(http_body "$base/" "$cfg")"
  printf '%s\n' "$html"
  # NOTE: no `head` in these pipelines. `head` exits as soon as its limit is hit
  # and SIGPIPEs the upstream producer; that is what made this guard miss the
  # 2026-07-25 beta outage — the run logged
  #   `printf: write error: Broken pipe`
  # harvested nothing from the bundle, and downgraded a real cross-env
  # misconfiguration to a WARN (job green). `awk` applies the same bound but
  # drains its input, so the producer is never killed.
  printf '%s' "$html" \
    | grep -oE '(src|href)="[^"]+"' \
    | sed -E 's/^[^"]*"//; s/"$//' \
    | grep -E '\.[mc]?js([?#]|$)' \
    | awk -v n="$FRONTEND_MAX_SCRIPTS" 'NR<=n' \
    | while IFS= read -r js_url; do
        [ -n "$js_url" ] || continue
        case "$js_url" in
          http://*|https://*) : ;;
          //*)  js_url="https:${js_url}" ;;
          /*)   js_url="${base%/}${js_url}" ;;
          *)    js_url="${base%/}/${js_url}" ;;
        esac
        # `--max-filesize` refuses an oversized asset outright rather than
        # truncating mid-stream, so there is no early pipe close and no SIGPIPE.
        # The config pipe carries the optional CF Access credentials on stdin;
        # curl drains it before exiting, so the loop's own stdin is untouched.
        printf '%s' "$cfg" | curl -s --config - --connect-timeout "$CONNECT_TIMEOUT" --max-time "$ASSET_MAX_TIME" \
          --max-filesize "$FRONTEND_MAX_ASSET_BYTES" \
          "$js_url" 2>/dev/null || true
        printf '\n'
      done
}

# frontend_manifest_api_url <base-url> — echo the apiUrl this front-end says it
# was BUILT against, and return 0. Returns 1 (echoing nothing) when the deploy
# predates the manifest or serves something else in its place.
#
# Deliberately pipe-free. Every false result this guard has produced came from a
# pipeline whose consumer exited early, SIGPIPEd the producer, and turned a real
# answer into a `write error: Broken pipe`. Bash pattern matching and
# `[[ =~ ]]` have no producer to kill.
frontend_manifest_api_url() {
  local base="$1" cfg="${2:-}" body
  # Cache-bust: Cloudflare fronts every one of these hosts, and a cached manifest
  # from the previous image would report the previous build's API host.
  # The optional config carries the CF Access credentials via stdin (never
  # argv); curl reads and drains it before executing, so this stays
  # pipe-hazard-free for the same reasons as above.
  body="$(printf '%s' "$cfg" | curl -s -H 'Accept: application/json' -H 'Cache-Control: no-cache' --config - \
    --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
    "${base%/}/${ENV_MANIFEST_PATH}?cb=$$-$(date -u '+%s')" 2>/dev/null || true)"

  # The app-web nginx config falls back to /index.html for unknown paths and
  # answers HTTP 200, so status alone cannot tell a manifest from the SPA shell.
  # Requiring the schema literal does.
  case "$body" in
    *"\"$ENV_MANIFEST_SCHEMA\""*) : ;;
    *) return 1 ;;
  esac

  if [[ "$body" =~ \"apiUrl\"[[:space:]]*:[[:space:]]*\"([^\"]+)\" ]]; then
    printf '%s' "${BASH_REMATCH[1]}"
    return 0
  fi
  # A manifest that reports `"apiUrl": null` is a build that never received the
  # variable. The build-time guards refuse that for a hosted build, so treat it
  # as "no usable manifest" and let the caller fall through.
  return 1
}

# check_frontend_hosts <label> <front-url> <expected-host> <foreign-hosts>
#
# Two strategies, in order:
#  1. The build-time env manifest (/env-manifest.json). Exact: PASS when the
#     artifact says it was built against <expected-host>, FAIL otherwise. No
#     <foreign-hosts> needed — anything that is not this environment's own API
#     host is wrong, in either direction.
#  2. Bundle-substring heuristic, only when the deploy predates the manifest
#     (set REQUIRE_ENV_MANIFEST=1 to make that a FAIL once both fronts ship it):
#     PASS : served front-end references <expected-host>.
#     FAIL : served front-end references ANY of <foreign-hosts> (space/comma sep).
#     WARN : nothing substantial could be fetched (ambiguous case).
check_frontend_hosts() {
  local label="$1" url="$2" expected="$3" foreign_list="$4" curl_cfg="${5:-}"
  local status hay f hit="" manifest_api_url manifest_host

  # ── Preferred path: ask the artifact. ───────────────────────────────────────
  # Tried BEFORE the root-reachability probe on purpose. Historically the admin
  # root answered 307 to `/signin`, so the old order made this guard permanently
  # inert — it warned "not reachable" and returned without inspecting anything.
  # The manifest is unauthenticated on hosts without edge auth; on
  # Access-enforced hosts (the admin custom domains) the probe presents the
  # service token via curl_cfg instead.
  # Substring search over the bundle cannot answer "which API was this built
  # against?" — verified against the live bundles on 2026-07-25, the production
  # bundle carries one inert `api-staging` literal (envDefaults) and the staging
  # bundle carries one inert `api-beta` literal (PRODUCTION_HOSTS). That is why
  # the heuristic below needs "expected wins" precedence, and why a
  # production-built bundle served from app-staging still reads as PASS there.
  # The manifest states the build's own input, so the comparison is exact and
  # symmetric in both directions.
  if [ -n "$expected" ] && manifest_api_url="$(frontend_manifest_api_url "$url" "$curl_cfg")"; then
    manifest_host="$(url_host "$manifest_api_url")"
    if [ "$manifest_host" = "$expected" ]; then
      pass "$label front-end env manifest names the expected API host" \
           "url=$url/$ENV_MANIFEST_PATH api_url=$manifest_api_url"
    else
      fail "$label front-end was BUILT against a foreign API host: $manifest_host" \
           "url=$url/$ENV_MANIFEST_PATH api_url=$manifest_api_url expected_host=$expected — cross-env build reuse (#646); force a source rebuild before releasing"
    fi
    return 0
  fi

  if [ "$REQUIRE_ENV_MANIFEST" = "1" ]; then
    fail "$label front-end serves no build-time env manifest" \
         "url=$url/$ENV_MANIFEST_PATH — REQUIRE_ENV_MANIFEST=1 and this deploy predates the manifest (#646); rebuild from source"
    return 0
  fi

  # ── Fallback: the pre-manifest heuristic, for deploys built before this landed.
  status="$(http_status "$url/" "$curl_cfg")"
  if [ "$status" != "200" ]; then
    warn "$label front-end serves no env manifest and is not directly readable" \
         "url=$url status=$status — deploy predates the manifest (#646); a rebuild makes this exact"
    return 0
  fi
  hay="$(frontend_assets "$url" "$curl_cfg")"

  # EXPECTED WINS. The app bundle always contains the envDefaults fallback
  # constant — `{accountDataSource:"fixtures",apiUrl:"https://api-staging..."}` —
  # so a foreign-host substring is present even in a correctly built production
  # bundle. Checking foreign first therefore fails forever once the real fix
  # lands (verified 2026-07-25: the repaired bundle carries api-beta x3 AND that
  # one api-staging literal). A bundle that references its OWN environment's API
  # host is correctly wired; stray fallback constants are noise.
  if [ -n "$expected" ] && grep -qF -- "$expected" <<<"$hay"; then
    pass "$label front-end references expected API host" "url=$url host=$expected"
    return 0
  fi

  # Match with a herestring, NOT `printf ... | grep`. `grep -q` exits on its first
  # match and SIGPIPEs the producer; under `set -o pipefail` that can turn a
  # successful match into a non-zero pipeline status, so the hit is discarded. The
  # 2026-07-25 production run harvested the full 10.5 MB bundle, which does contain
  # api-staging, yet logged `line 165: printf: write error: Broken pipe` and fell
  # through to the expected-host branch. A herestring has no producer to kill.
  for f in $(printf '%s' "$foreign_list" | tr ',' ' '); do
    [ -n "$f" ] || continue
    if grep -qF -- "$f" <<<"$hay"; then
      hit="$f"
      break
    fi
  done
  if [ -n "$hit" ]; then
    fail "$label front-end serves a FOREIGN environment API host: $hit" \
         "url=$url expected_host=$expected — cross-env build reuse (#646); force a source rebuild before releasing"
    return 0
  fi

  if [ -n "$expected" ] && [ "${#hay}" -gt "$FRONTEND_MIN_HARVEST_BYTES" ]; then
    # We fetched a real bundle and it names NEITHER this environment's API host
    # nor a known foreign one. That is not ambiguity — a front-end that never
    # references its own API cannot be correctly configured. Warning here is what
    # let the production customer host serve a staging-wired bundle behind a
    # green run, so this fails closed.
    fail "$label front-end never references its own API host ($expected)" \
         "url=$url harvested_bytes=${#hay} — the bundle is wired to some other environment (#646); force a source rebuild"
  else
    # Genuinely ambiguous: nothing substantial came back (asset blocked, oversized,
    # or the page ships no JS), so there is nothing to judge.
    warn "$label front-end assets could not be inspected" \
         "url=$url harvested_bytes=${#hay} expected_host=$expected"
  fi
}

check_legacy_redirect() {
  local label="$1" legacy_base="$2" canonical_base="$3" probe_path="$4"
  local result status redirect expected
  result="$(curl -sS -o /dev/null \
    --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
    -w '%{http_code}\t%{redirect_url}' \
    "${legacy_base%/}${probe_path}" 2>/dev/null || true)"
  IFS=$'\t' read -r status redirect <<< "$result"
  expected="${canonical_base%/}${probe_path}"

  if [ "$status" = "308" ] && [ "$redirect" = "$expected" ]; then
    pass "$label redirects to the canonical production hostname" \
         "status=$status target=$redirect"
  else
    fail "$label did not preserve path/query on its canonical redirect" \
         "status=${status:-000} target=${redirect:-none} expected=$expected"
  fi
}

echo "================================================================"
echo " GoGoCash Railway — production-readiness acceptance"
echo " API_URL   = $API_URL"
echo " ADMIN_URL = $ADMIN_URL"
echo " $(date -u '+%Y-%m-%dT%H:%M:%SZ')"
echo "================================================================"

body="$(http_body "$API_URL/health")"
status="$(http_status "$API_URL/health")"
if [ "$status" = "200" ] && printf '%s' "$body" | grep -q '"status":"ok"'; then
  pass "API /health returns 200 ok" "body=$body"
else
  fail "API /health did not return 200 ok" "status=$status body=$body"
fi

status="$(http_status "$API_URL/offer/top-brands")"
body="$(http_body "$API_URL/offer/top-brands" | head -c 200)"
if [ "$status" = "200" ] && printf '%s' "$body" | grep -qE '^\s*[\[{]'; then
  pass "API DB route /offer/top-brands returns 200 JSON (Mongo reachable)" \
       "status=$status body[0:80]=$(printf '%s' "$body" | head -c 80)"
else
  fail "API DB route /offer/top-brands failed (Mongo unreachable?)" \
       "status=$status body[0:120]=$body"
fi

signin_probe="$(http_status_redirect "$ADMIN_URL/signin" "$ACCESS_CURL_CONFIG")"
IFS=$'\t' read -r status redirect <<< "$signin_probe"
if [ "$status" = "200" ]; then
  pass "Admin /signin returns 200" "status=$status"
elif [ "$status" = "302" ] && [[ "${redirect:-}" == *cloudflareaccess.com* ]]; then
  # Access is enforcing. Without a service token the Next app is unreachable,
  # so this check can only prove the hostname is up and gated (#2148). A2
  # still proves /admin/login on the API. A configured token that still 302s
  # is a broken token, not "Access is working".
  if [ -n "$ACCESS_CURL_CONFIG" ]; then
    fail "Admin /signin still 302 with CF Access service token" \
         "status=$status — token did not punch through Access"
  else
    pass "Admin /signin is gated by Cloudflare Access" \
         "status=302 host=$(url_host "$ADMIN_URL") — set CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET so this check proves the Next app, not just the edge"
  fi
else
  fail "Admin /signin did not return 200" "status=$status"
fi

status="$(http_status "$API_URL/tasks/update-conversions/anything")"
if [ "$status" = "401" ]; then
  pass "Admin /tasks/* rejects unauthenticated calls (401)" "status=$status"
else
  fail "Admin /tasks/* did NOT reject unauthenticated call (expected 401)" \
       "status=$status — money-mutation routes may be exposed"
fi

# Escapes backslash and double quote, so a value is a valid JSON string and a
# valid double-quoted curl config string. Credentials never reach argv.
dq_escape() {
  local s=${1//\\/\\\\}
  s=${s//\"/\\\"}
  printf '%s' "$s"
}

# A2a: a direct login must be refused. Only the admin server may reach
# /admin/login, and it proves that with x-admin-forwarder, which this probe never
# sends. AdminForwarderGuard refuses before the rate limiter or the lockout, so
# nothing is written. The body is a fixed dummy identity, never a real credential,
# piped on stdin. Runs only when ADMIN_FORWARDER_PROBE=1.
if [ "${ADMIN_FORWARDER_PROBE:-}" = "1" ]; then
  a2a_body="$(mktemp)"
  a2a_status="$(printf '%s' '{"email":"forwarder-probe@invalid.example","password":"forwarder-probe-not-a-password"}' \
      | curl -s -o "$a2a_body" -w '%{http_code}' \
          --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
          -X POST "$API_URL/admin/login" \
          -H 'Content-Type: application/json' \
          --data-binary @- 2>/dev/null || true)"
  if [ "$a2a_status" = "403" ] \
    && grep -q '"code":"ADMIN_FORWARDER_REQUIRED"' "$a2a_body" \
    && ! grep -q '"token"' "$a2a_body"; then
    pass "Direct POST /admin/login is refused by the admin forwarder gate (A2a)" "status=$a2a_status"
  else
    fail "Direct POST /admin/login was not refused by the admin forwarder gate (A2a)" "status=$a2a_status"
  fi
  rm -f "$a2a_body"
  a2a_body=""
else
  printf '[%s] Forwarder probe skipped (set ADMIN_FORWARDER_PROBE=1 for A2a)\n' "$(c_dim SKIP)"
fi

# A2b: sign in through the admin host, the way a person does. It needs the Access
# config too, or the host answers with its login redirect. The GET and the POST
# both carry the config on stdin, so credentials never reach argv.
if [ -n "${ADMIN_EMAIL:-}" ] && [ -n "${ADMIN_PASSWORD:-}" ]; then
  if [ -n "$ACCESS_CURL_CONFIG" ]; then
    # Refused before any request is built, so no value is sent or printed.
    case "$ADMIN_EMAIL$ADMIN_PASSWORD" in
      *[[:cntrl:]]*)
        fail "A2b refused: ADMIN_EMAIL or ADMIN_PASSWORD contains a control character"
        ;;
      *)
        a2b_jar="$(mktemp)"
        a2b_csrf="$(printf '%s' "$ACCESS_CURL_CONFIG" \
          | curl -s -c "$a2b_jar" --config - \
              --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
              "$ADMIN_URL/api/auth/csrf" 2>/dev/null \
          | sed -n 's/.*"csrfToken":"\([^"]*\)".*/\1/p')"
        case "$a2b_csrf" in
          "")
            fail "Admin sign-in through the admin host set no session (A2b)" "csrf=missing"
            ;;
          *[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-]*)
            fail "A2b refused: unexpected characters in the csrf token"
            ;;
          *)
            printf '%s\ndata-urlencode = "csrfToken=%s"\ndata-urlencode = "email=%s"\ndata-urlencode = "password=%s"\ndata = "json=true"\n' \
              "$ACCESS_CURL_CONFIG" "$(dq_escape "$a2b_csrf")" \
              "$(dq_escape "$ADMIN_EMAIL")" "$(dq_escape "$ADMIN_PASSWORD")" \
              | curl -s -o /dev/null -b "$a2b_jar" -c "$a2b_jar" --config - \
                  --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
                  -X POST "$ADMIN_URL/api/auth/callback/credentials" 2>/dev/null || true
            if grep -q 'next-auth.session-token' "$a2b_jar" 2>/dev/null; then
              pass "Admin sign-in through the admin host sets a session (A2b)"
            else
              fail "Admin sign-in through the admin host set no session (A2b)" "csrf=present"
            fi
            ;;
        esac
        rm -f "$a2b_jar"
        a2b_jar=""
        ;;
    esac
  else
    printf '[%s] Admin sign-in via the admin host skipped (set CF_ACCESS_CLIENT_ID + CF_ACCESS_CLIENT_SECRET for A2b)\n' "$(c_dim SKIP)"
  fi
else
  printf '[%s] Admin login skipped (set ADMIN_EMAIL + ADMIN_PASSWORD for A2b)\n' "$(c_dim SKIP)"
fi

if [ -n "$ADMIN_JWT" ]; then
  status="$(curl -s -o /dev/null -w '%{http_code}' \
    --connect-timeout "$CONNECT_TIMEOUT" --max-time 120 \
    -H "Authorization: Bearer $ADMIN_JWT" \
    "$API_URL/tasks/update-conversions/trigger" 2>/dev/null || echo "000")"
  if [ "$status" = "200" ] || [ "$status" = "201" ]; then
    pass "Cron force-trigger /tasks/update-conversions succeeded ($status)" \
         "now grep railway logs for: 'allConversions new' / 'done'"
  else
    fail "Cron force-trigger /tasks/update-conversions failed" \
         "status=$status (401=bad/expired JWT, 429=rate-limited, 5xx=app error)"
  fi
else
  printf '[%s] Cron force-trigger skipped (set ADMIN_JWT to enable D2 check)\n' \
    "$(c_dim SKIP)"
fi

if [ -n "$STAGING_API_URL" ]; then
  staging_health="$(http_status "$STAGING_API_URL/health")"
  if [ "$staging_health" = "200" ]; then
    pass "Staging custom domain /health returns 200" "url=$STAGING_API_URL"
  elif curl -sSI --max-time "$MAX_TIME" "$STAGING_API_URL/health" 2>/dev/null | grep -qi 'server: railway'; then
    pass "Staging custom domain served by Railway" "url=$STAGING_API_URL"
  else
    warn "Staging custom domain not yet on Railway (DNS cutover pending?)" \
         "url=$STAGING_API_URL status=$staging_health"
  fi
else
  printf '[%s] Staging custom-domain probe skipped (set STAGING_API_URL to enable)\n' \
    "$(c_dim SKIP)"
fi

merchants_guard_status="$(http_status "$API_URL/gototrack/merchants")"
if [ "$merchants_guard_status" = "401" ]; then
  pass "gototrack/merchants rejects unauthenticated calls (401)" \
       "status=$merchants_guard_status"
elif [ "$merchants_guard_status" = "200" ]; then
  fail "gototrack/merchants did NOT reject unauthenticated calls" \
       "status=$merchants_guard_status — customer-scoped merchant routes may be exposed"
else
  fail "gototrack/merchants unauthenticated guard returned unexpected status" \
       "status=$merchants_guard_status"
fi

if [ -n "$CUSTOMER_JWT" ]; then
  merchants_status="$(customer_http_status "$API_URL/gototrack/merchants")"
  merchants="$(customer_http_body "$API_URL/gototrack/merchants" | head -c 500)"
  if [ "$merchants_status" = "200" ] && [ -n "$merchants" ] && [ "$merchants" != "[]" ]; then
    pass "gototrack/merchants has data (authenticated customer probe)"
  elif [ "$merchants_status" = "401" ] || [ "$merchants_status" = "403" ]; then
    fail "gototrack/merchants rejected CUSTOMER_JWT" \
         "status=$merchants_status (bad, expired, or wrong-scope customer token)"
  elif [ "$merchants_status" = "200" ]; then
    warn "gototrack/merchants empty — point MONGO_URI at Atlas staging for real data"
  else
    fail "gototrack/merchants returned unexpected authenticated status" \
         "status=$merchants_status body[0:200]=$merchants"
  fi
else
  printf '[%s] gototrack/merchants authenticated data probe skipped (set CUSTOMER_JWT to enable)\n' \
    "$(c_dim SKIP)"
fi

# ── Cross-environment API-host guard (#646) ───────────────────────────────────
# EXPECTED_API_HOST is the host THIS environment must talk to, derived from
# $API_URL — the same explicit per-env input the checks above already use (the
# smoke workflows set API_URL per environment). FOREIGN_API_HOSTS (configured at
# the top of this file, set per env by the workflows) lists the API hosts of
# OTHER environments.
#
# HARD-FAIL CONDITION: a deployed front-end that was BUILT against an API host
# other than this environment's — e.g. a beta deploy serving an image built with
# api-staging (the 2026-07-24 incident). The answer comes from the front-end's
# own build-time env manifest when it has one; otherwise from the legacy
# bundle-substring fallback, which stays WARN on the ambiguous cases.
EXPECTED_API_HOST="$(url_host "$API_URL")"

APP_WEB_URL="${APP_WEB_URL:-${STAGING_APP_URL:-https://app-staging.gogocash.co}}"
check_frontend_hosts "app-web" "$APP_WEB_URL" "$EXPECTED_API_HOST" "$FOREIGN_API_HOSTS"

# The admin front-end inlines the same API host (NEXT_PUBLIC_API_URL) at build
# time, so it is subject to the identical cross-env reuse failure — guard it too.
ADMIN_WEB_URL="${ADMIN_WEB_URL:-$ADMIN_URL}"
check_frontend_hosts "admin" "$ADMIN_WEB_URL" "$EXPECTED_API_HOST" "$FOREIGN_API_HOSTS" "$ACCESS_CURL_CONFIG"

if [ -n "$LEGACY_APP_URL" ] || [ -n "$LEGACY_ADMIN_URL" ] || [ -n "$LEGACY_API_URL" ]; then
  if [ -n "$LEGACY_APP_URL" ]; then
    check_legacy_redirect \
      "Legacy customer alias" "$LEGACY_APP_URL" "$APP_WEB_URL" \
      "/login?source=canonical-host-smoke"
  fi
  if [ -n "$LEGACY_ADMIN_URL" ]; then
    check_legacy_redirect \
      "Legacy admin alias" "$LEGACY_ADMIN_URL" "$ADMIN_URL" \
      "/signin?source=canonical-host-smoke"
  fi
  if [ -n "$LEGACY_API_URL" ]; then
    legacy_api_health="$(http_status "$LEGACY_API_URL/health")"
    if [ "$legacy_api_health" = "200" ]; then
      pass "Legacy API alias remains available for installed old clients" \
           "url=$LEGACY_API_URL/health"
    else
      fail "Legacy API compatibility alias is unavailable" \
           "url=$LEGACY_API_URL/health status=$legacy_api_health"
    fi
  fi
else
  printf '[%s] Legacy production-host probes skipped (retired / not configured)\n' \
    "$(c_dim SKIP)"
fi

echo "----------------------------------------------------------------"
printf 'RESULT: %s passed, %s failed, %s warnings\n' \
  "$(c_green "$PASS_COUNT")" \
  "$([ "$FAIL_COUNT" -gt 0 ] && c_red "$FAIL_COUNT" || c_green "$FAIL_COUNT")" \
  "$([ "$WARN_COUNT" -gt 0 ] && c_yellow "$WARN_COUNT" || c_green "$WARN_COUNT")"
echo "================================================================"

[ "$FAIL_COUNT" -eq 0 ]
