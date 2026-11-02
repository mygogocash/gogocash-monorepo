import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { redesignGuardFindings } from "../../scripts/redesign-guards.mjs";

/**
 * Meta-test for the redesign guards gate (#5307), built the way
 * `controlSystemContract.test.ts` drives its gate: spawn the real script
 * against a fixture and assert on its exit code and output, because "does it
 * exit non-zero" is the whole contract the `lint:ci` wiring depends on.
 */
const adminRoot = process.cwd();
const scriptPath = resolve(adminRoot, "scripts/check-redesign-guards.mjs");

function runGate(...args: string[]) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: adminRoot,
    encoding: "utf8",
  });
}

function fixture(name: string) {
  return resolve(adminRoot, "lint-fixtures/redesign-guards", name);
}

describe("check-redesign-guards", () => {
  it.each([
    [
      "money printed with toFixed and no cut",
      "MONEY-TO-FIXED  ::  row.amount.toFixed(2)",
    ],
    [
      "money rounded with Math.round",
      "MONEY-MATH-ROUND  ::  Math.round(row.fee * 100)",
    ],
    [
      "money decimals set outside the kit",
      "MONEY-FRACTION-DIGITS  ::  Intl.NumberFormat(",
    ],
    [
      "a date in the viewer's zone",
      "VIEWER-ZONE-DATE  ::  row.createdAt.toLocaleDateString(",
    ],
    [
      "a date toLocaleString in the viewer's zone",
      "VIEWER-ZONE-DATE  ::  row.createdAt.toLocaleString(",
    ],
    [
      "a DateTimeFormat in the viewer's zone",
      "VIEWER-ZONE-DATE  ::  Intl.DateTimeFormat(",
    ],
  ])("given %s > then it exits 1 and names it", (_label, expected) => {
    const result = runGate(fixture("offenders.tsx"));

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(expected);
  });

  it("given a redesign test on its own QueryClient > then it exits 1 and points at the app's client", () => {
    const result = runGate(fixture("offenders.test.tsx"));

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("TEST-QUERY-CLIENT  ::  new QueryClient(");
    expect(result.stderr).toContain("makeTestQueryClient()");
  });

  it("given a failure > then it says how to suppress a correct exception", () => {
    expect(runGate(fixture("offenders.tsx")).stderr).toContain("guard-ok:");
  });

  /**
   * The over-reach guard: a cut amount printed with toFixed, counts and
   * percents, Bangkok-pinned dates, a suppressed UTC label and the app's query
   * client, every shape most likely to be caught by a rule that is too broad.
   */
  it("given fixtures that obey the guards > then it exits 0 and says nothing", () => {
    const result = runGate(fixture("clean.tsx"), fixture("clean.test.tsx"));

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("2 file(s) clean");
  });

  it("given the whole redesign tree > then it is green and reports the work remaining", () => {
    const result = runGate();

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toMatch(/known finding\(s\) still to fix/);
  });
});

describe("redesignGuardFindings", () => {
  const rules = (source: string, file = "src/redesign/x/model.ts") =>
    redesignGuardFindings(source, file).map((f) => f.rule);

  it("given the kit formatter > then it may set money decimals", () => {
    const source =
      'const M = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2 });';
    expect(rules(source, "src/redesign/format.ts")).toEqual([]);
    expect(rules(source)).toEqual(["money-fraction-digits"]);
  });

  it("given a test file > then only the query client rule runs", () => {
    const source =
      "const c = new QueryClient(); const s = row.amount.toFixed(2);";
    expect(rules(source, "src/redesign/x/Page.test.tsx")).toEqual([
      "test-query-client",
    ]);
    expect(rules(source)).toEqual(["money-to-fixed"]);
  });

  it("given names that only look like money or dates > then nothing", () => {
    expect(
      rules(
        "feed.toFixed(1); coffee.toFixed(1); pathBase.toFixed(1); counts.update.toLocaleString();",
      ),
    ).toEqual([]);
  });

  it("given a cut first > then toFixed only prints it", () => {
    expect(rules("cutMoney2(row.amount).toFixed(2)")).toEqual([]);
    expect(rules("Number(row.amount).toFixed(2)")).toEqual(["money-to-fixed"]);
    expect(rules("(satang / 100).toFixed(2)")).toEqual(["money-to-fixed"]);
    expect(rules("(row.totalFee).toFixed(2)")).toEqual(["money-to-fixed"]);
  });
});
