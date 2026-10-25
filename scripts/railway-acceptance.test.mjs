// Contract: railway-acceptance staging custom-domain probe is opt-in.
//
// Preview/production smokes must not ping api-staging by default — that noise
// masked real env pairing and implied staging DNS was part of every gate.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = readFileSync(
  resolve(repoRoot, "scripts/railway-acceptance.sh"),
  "utf8",
);

test("railway-acceptance > STAGING_API_URL defaults empty (opt-in probe)", () => {
  assert.match(
    script,
    /STAGING_API_URL="\$\{STAGING_API_URL:-\}"/,
    "STAGING_API_URL must default empty so preview/prod smokes skip staging DNS",
  );
  assert.doesNotMatch(
    script,
    /STAGING_API_URL="\$\{STAGING_API_URL:-https:\/\/api-staging\.gogocash\.co\}"/,
    "must not hard-default to api-staging",
  );
});

test("railway-acceptance > staging probe gated on non-empty STAGING_API_URL", () => {
  assert.match(
    script,
    /if \[ -n "\$STAGING_API_URL" \]; then/,
    "staging custom-domain checks must run only when STAGING_API_URL is set",
  );
});

test("railway-acceptance > legacy web/admin aliases must 308 while API stays directly available", () => {
  assert.match(script, /check_legacy_redirect/);
  assert.match(
    script,
    /\[ "\$status" = "308" \] && \[ "\$redirect" = "\$expected" \]/,
    "legacy web/admin aliases must preserve path and query on a 308",
  );
  assert.match(
    script,
    /http_status "\$LEGACY_API_URL\/health"/,
    "the old-client API bridge must remain a direct health-checked alias",
  );
});

test("railway-acceptance > gototrack merchant smoke supports optional customer auth", () => {
  assert.match(
    script,
    /CUSTOMER_JWT="\$\{CUSTOMER_JWT:-\}"/,
    "customer token must be an explicit opt-in env var",
  );
  assert.match(
    script,
    /gototrack\/merchants rejects unauthenticated calls \(401\)/,
    "smoke must still prove the customer route is guarded",
  );
  assert.match(
    script,
    /gototrack\/merchants authenticated data probe skipped \(set CUSTOMER_JWT to enable\)/,
    "missing customer auth should be reported as SKIP, not WARN",
  );
  assert.doesNotMatch(
    script,
    /gototrack\/merchants requires authentication[\s\S]*skipping data check/,
    "expected auth should not consume the warning budget",
  );
});

test("railway-acceptance > CUSTOMER_JWT is not passed as a curl command argument", () => {
  assert.match(
    script,
    /customer_http_status\(\)[\s\S]*--config -/,
    "authenticated status probe should feed curl config over stdin",
  );
  assert.match(
    script,
    /customer_http_body\(\)[\s\S]*--config -/,
    "authenticated body probe should feed curl config over stdin",
  );
  assert.doesNotMatch(
    script,
    /-H "Authorization: Bearer \$CUSTOMER_JWT"/,
    "CUSTOMER_JWT must not appear in curl argv",
  );
});

test("railway-acceptance > CF Access token is gated on BOTH vars and never passed via curl argv", () => {
  assert.match(
    script,
    /if \[ -n "\$CF_ACCESS_CLIENT_ID" \] && \[ -n "\$CF_ACCESS_CLIENT_SECRET" \]; then/,
    "headers must only attach when BOTH CF Access vars are set",
  );
  assert.match(
    script,
    /CF-Access-Client-Secret: %s/,
    "the secret should be materialized only inside the stdin curl config",
  );
  assert.match(
    script,
    /"\$CF_ACCESS_CLIENT_ID" "\$CF_ACCESS_CLIENT_SECRET"/,
    "the config printf must consume the CF Access vars (and nothing else must)",
  );
  assert.doesNotMatch(
    script,
    /-H "CF-Access-Client-(Id|Secret)[:\$]/,
    "CF Access credentials must not appear in curl argv (ps-visible)",
  );
  assert.match(
    script,
    /CF Access service token is partially configured/,
    "half-configured credentials must WARN instead of failing silently",
  );
});

test("railway-acceptance > admin /signin treats an Access login 302 as up when no service token is configured (#2148)", () => {
  assert.match(
    script,
    /http_status_redirect "\$ADMIN_URL\/signin" "\$ACCESS_CURL_CONFIG"/,
    "the admin /signin check must capture status AND Location via the Access config",
  );
  assert.match(
    script,
    /cloudflareaccess\.com/,
    "a 302 must be recognized as Cloudflare Access, not a generic redirect",
  );
  assert.match(
    script,
    /Admin \/signin is gated by Cloudflare Access/,
    "missing CLOUDFLARE_ACCESS_CLIENT_* must PASS (host is up, Access is enforcing) instead of FAIL 302",
  );
  assert.match(
    script,
    /Admin \/signin still 302 with CF Access service token/,
    "a configured token that still 302s must FAIL — the token did not punch through",
  );
});

test("railway-acceptance > admin probes present the Access config, generic probes stay credential-free", () => {
  assert.match(
    script,
    /http_status_redirect "\$ADMIN_URL\/signin" "\$ACCESS_CURL_CONFIG"/,
    "the admin /signin check must present the Access config",
  );
  assert.match(
    script,
    /check_frontend_hosts "admin" "\$ADMIN_WEB_URL" "\$EXPECTED_API_HOST" "\$FOREIGN_API_HOSTS" "\$ACCESS_CURL_CONFIG"/,
    "the admin front-end host check must present the Access config",
  );
  assert.doesNotMatch(
    script,
    /check_frontend_hosts "app-web"[^\n]*ACCESS_CURL_CONFIG/,
    "app-web is not Access-enforced and must stay credential-free",
  );
  assert.match(
    script,
    /http_status\(\)[\s\S]{0,400}--config -/,
    "http_status must feed any credentials via --config - on stdin",
  );
});

test("railway-acceptance > A2 proves the admin forwarder gate and signs in through the admin host", () => {
  assert.match(
    script,
    /ADMIN_FORWARDER_REQUIRED/,
    "A2a must expect the forwarder refusal code, not a token",
  );
  assert.match(
    script,
    /--data-binary @-/,
    "A2a must pipe its JSON body on stdin, never on the command line",
  );
  assert.match(
    script,
    /api\/auth\/callback\/credentials/,
    "A2b must sign in through the admin host's NextAuth credentials callback",
  );
  assert.match(
    script,
    /data-urlencode = "password=/,
    "A2b must hand the password to curl through the stdin config",
  );
  assert.doesNotMatch(
    script,
    /-d "\{\\"email/,
    "the old command-line credential body must be gone",
  );
  const start = script.indexOf("# A2a:");
  const end = script.indexOf("Admin login skipped");
  assert.ok(
    start >= 0 && end > start,
    "A2 must be a bounded block so its checks can be scoped to it",
  );
  assert.doesNotMatch(
    script.slice(start, end),
    /body\[0:120\]|head -c 120/,
    "A2 must not print a response body preview",
  );
});
