import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * The design-token ratchet for the customer app (#3357). It runs the audit in
 * scripts/design-tokens/audit.mjs over every file under `src/` and `app/`
 * (found by walking the folders, so a new screen is scanned without anyone
 * listing it) and compares what no other check covers with the app's own
 * baseline. A new hard-coded colour, font size, line height, spacing or radius
 * fails here; a fixed one must be removed from the baseline.
 *
 * To fix a failure: use a token from src/theme, add a `design-ok:` comment that
 * says why the literal is right, or propose an allow rule in
 * scripts/design-tokens/policy.json. After fixing drift, run
 * `npm run design-tokens:baseline` at the repository root and commit the
 * smaller baseline; leave the app's ceiling in policy.json alone, so two fixes
 * never edit the same line (a separate ratchet change lowers it). A baseline
 * over its ceiling fails here too, and the rewrite never grows a baseline
 * without the stamped ceiling line it prints. Reference:
 * docs/frontend/token-drift-audit.md.
 */
const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);

describe("design token ratchet", () => {
  it("given the whole app > then no hard-coded design value is new or fixed against the recorded baseline", () => {
    const run = spawnSync(
      process.execPath,
      [
        path.join(repoRoot, "scripts/design-tokens/audit.mjs"),
        "--app",
        "app",
        "--check",
        path.join(repoRoot, "scripts/design-tokens/baseline.app.json"),
      ],
      { cwd: repoRoot, encoding: "utf8" },
    );
    expect(run.stderr, run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/no new drift/);
  });
});
