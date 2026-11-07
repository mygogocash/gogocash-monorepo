import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { controlSystemViolations } from "../../scripts/control-system.mjs";

/**
 * Meta-test for the control-system gate, built the way
 * `darkModeContract.test.ts` drives the dark-pairs gate: spawn the real script
 * against a fixture and assert on its exit code and output.
 *
 * A gate is the one kind of code where unit-testing the internals is not
 * enough. "Does it exit non-zero" is the entire contract the CI wiring depends
 * on, and that cannot be observed by importing a function.
 */
const adminRoot = process.cwd();
const scriptPath = resolve(adminRoot, "scripts/check-control-system.mjs");

function runGate(...args: string[]) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: adminRoot,
    encoding: "utf8",
  });
}

function fixture(name: string) {
  return resolve(adminRoot, "lint-fixtures/control-system", name);
}

describe("check-control-system", () => {
  it("given a fixture full of departures > then it exits 1", () => {
    expect(runGate(fixture("off-system.tsx")).status).toBe(1);
  });

  it.each([
    ["an off-ladder height", "OFF-LADDER-HEIGHT[h-10]"],
    ["blue duplicating brand", "OFF-ROLE-FILL[bg-blue-600]"],
    ["raw red instead of the error ramp", "OFF-ROLE-FILL[bg-red-600]"],
    ["the hover step as a resting fill", "OFF-ROLE-FILL[bg-brand-600]"],
    ["a border of neither weight", "OFF-SYSTEM-SURFACE[dark:border-gray-700]"],
    ["an undocumented dark surface", "OFF-SYSTEM-SURFACE[dark:bg-gray-800]"],
    ["a partial-opacity grey", "OFF-SYSTEM-SURFACE[dark:bg-gray-900/40]"],
    // `accept="image/*"` opens no comment (#5705, review round 2 L3).
    ["an off-ladder height after an upload box", "OFF-LADDER-HEIGHT[h-12]"],
  ])("given %s > then it is named in the output", (_label, expected) => {
    expect(runGate(fixture("off-system.tsx")).stderr).toContain(expected);
  });

  it("given a failure > then it says how to fix it", () => {
    const result = runGate(fixture("off-system.tsx"));

    expect(result.stderr).toContain("docs/CONTROL_SYSTEM_CLEANUP_PLAN.md");
    expect(result.stderr).toContain("control-ok:");
  });

  /**
   * The over-reach guard. This fixture holds the hover step used correctly as a
   * hover, both legitimate border weights, a badge, an avatar and a spinner —
   * every shape most likely to be caught by a rule that is too broad.
   */
  it("given a fixture that obeys the system > then it exits 0 and says nothing", () => {
    const result = runGate(fixture("on-system.tsx"));

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("1 file(s) clean");
  });

  /**
   * The whole-tree run is what CI executes. It must be green while the
   * migration is outstanding, and it must say how much is left rather than
   * implying the tree already conforms.
   */
  it("given the whole tree > then it is green and reports the work remaining", () => {
    const result = runGate();

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toMatch(/known finding\(s\) still to migrate/);
  });
});

/**
 * Rules that must NOT fire. Each was either a false positive found while
 * building the gate, or a shape whose misclassification would force a pointless
 * edit onto an unrelated file.
 */
describe("controlSystemViolations precision", () => {
  it.each([
    ["a spinner", "h-8 w-8 animate-spin rounded-full border-2"],
    ["an avatar", "h-10 w-10 rounded-full object-cover"],
    [
      "a badge with no interaction",
      "bg-blue-100 text-blue-800 rounded-full px-2",
    ],
    ["the hover step used as a hover", "bg-brand-500 px-4 hover:bg-brand-600"],
    ["a control border", "border border-gray-300 px-3 dark:border-gray-600"],
    [
      "a card border",
      "rounded-2xl border border-gray-200 dark:border-gray-800",
    ],
    ["the page background", "bg-gray-50 dark:bg-gray-900"],
    ["a badge dark treatment", "bg-success-50 dark:bg-success-500/15 px-2"],
  ])("given %s > then nothing is reported", (_label, classString) => {
    expect(controlSystemViolations(classString)).toEqual([]);
  });

  /**
   * A skeleton row is not a control, so its height is not judged — but its dark
   * surface still is. Written as one case because the interesting property is
   * that the two rules are independent: being exempt from one does not exempt
   * you from the other, which is the same property the baseline relies on.
   */
  it("given a skeleton row > then its height is ignored but its surface is not", () => {
    const found = controlSystemViolations(
      "h-10 rounded bg-gray-200 dark:bg-gray-700",
    );

    expect(found.map((f) => f.rule)).toEqual(["off-system-surface"]);
    expect(found[0].token).toBe("dark:bg-gray-700");
  });

  it("given min-h-10 on a control > then it is reported by its real name", () => {
    const found = controlSystemViolations("min-h-10 rounded-md px-2 py-2");

    expect(found).toHaveLength(1);
    expect(found[0].token).toBe("min-h-10");
  });

  /**
   * A skeleton row is `h-10 rounded bg-gray-200` and an avatar is
   * `h-10 w-10 object-cover`. Horizontal padding is what separates a real
   * control from both, so removing it must silence the height rule.
   */
  it("given the same height without horizontal padding > then it is not a control", () => {
    expect(controlSystemViolations("h-10 w-full rounded-lg border")).toEqual(
      [],
    );
    expect(
      controlSystemViolations("h-10 w-full rounded-lg border px-4"),
    ).toHaveLength(1);
  });
});
