import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Meta-test for `scripts/check-dark-pairs.mjs`, structured like
 * `lintContract.test.ts`: spawn the real checker against fixtures whose verdict
 * is known, so the gate itself is covered rather than merely present.
 *
 * A gate nobody tests is a gate that silently stops finding things — this is the
 * check that would notice if a regex edit made the scanner permissive.
 */
const adminRoot = process.cwd();
const scriptPath = resolve(adminRoot, "scripts/check-dark-pairs.mjs");

function runChecker(fixture: string) {
  return spawnSync(
    process.execPath,
    [scriptPath, resolve(adminRoot, "lint-fixtures/dark-mode", fixture)],
    { cwd: adminRoot, encoding: "utf8" },
  );
}

describe("Admin dark-mode pairing contract", () => {
  it("rejects a card shell, severity map, and pill that lack dark twins", () => {
    const result = runChecker("unpaired-surface.tsx");

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);

    // Every shape from the original regression must be named, not just some.
    for (const token of [
      "bg-white",
      "text-gray-900",
      "bg-gray-100",
      "bg-error-50",
      "bg-success-50",
      "bg-warning-50",
    ]) {
      expect(result.stderr).toContain(token);
    }
    expect(result.stderr).toContain("unpaired-surface.tsx");
  });

  it("accepts correctly paired surfaces and honours the dark-ok escape hatch", () => {
    const result = runChecker("paired-surface.tsx");

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
  });

  // NOTE: the whole-tree scan is deliberately NOT repeated here. `lint:dark-pairs`
  // already runs it in `lint` and `lint:ci`, and duplicating a 450-file subprocess
  // scan inside vitest only added CPU contention to the coverage run — enough to
  // make an unrelated timing-sensitive test flake. The fixtures above are what
  // this file is for: they prove the scanner still reports, and still exonerates.
});
