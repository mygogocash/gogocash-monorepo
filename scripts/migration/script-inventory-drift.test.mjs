import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The list of scripts that reach MongoDB (docs/migration/script-inventory.json,
// #6361) is checked by an API spec. A pull request that only adds a script at
// the repo root runs no API test, so this test runs the same check from the
// delivery tests, which run locally and in CI whenever a file under scripts/
// or the root package.json changes.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("the script inventory lists every script that reaches MongoDB", () => {
  const result = spawnSync(
    "npm",
    ["run", "-s", "audit:script-inventory", "-w", "gogocash-api", "--", "--check"],
    { cwd: REPO_ROOT, encoding: "utf8" },
  );
  assert.equal(
    result.status,
    0,
    `the list is stale:\n${result.stderr}\nRun: npm run audit:script-inventory -w gogocash-api`,
  );
});
