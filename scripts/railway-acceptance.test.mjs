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
