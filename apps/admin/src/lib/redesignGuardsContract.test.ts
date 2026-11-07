import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { scanSource } from "../../scripts/redesign-guards.mjs";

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

/** One run per fixture set for the read-only cases: the gate parses every file. */
const readOnlyRuns = new Map<string, ReturnType<typeof runGate>>();
function runGateOnce(...args: string[]) {
  const key = args.join("\u0000");
  if (!readOnlyRuns.has(key)) readOnlyRuns.set(key, runGate(...args));
  return readOnlyRuns.get(key)!;
}

/** The baseline's size when the gate landed (#5307). It only goes down. */
const BASELINE_AT_MOST = 16;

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
      'MONEY-FRACTION-DIGITS  ::  Intl.NumberFormat("en-US", { minimumFractionDigits: 2',
    ],
    [
      "a currency style",
      'MONEY-FRACTION-DIGITS  ::  Intl.NumberFormat("en-US", { style: "currency"',
    ],
    [
      "money options passed in a variable",
      'MONEY-FRACTION-DIGITS  ::  row.amount.toLocaleString("en-US", MONEY_OPTIONS)',
    ],
    [
      "a cut amount rounded again",
      "MONEY-TO-FIXED  ::  cutMoney2(row.amount).toFixed(0)",
    ],
    ["plural fees", "MONEY-TO-FIXED  ::  row.totalFees.toFixed(2)"],
    [
      "a two-decimal formatter kept under a name that is not money (#5318 r2 M1)",
      'MONEY-FRACTION-DIGITS  ::  Intl.NumberFormat("en-US", { maximumFractionDigits: 2',
    ],
    [
      "money at Intl's default decimals",
      'MONEY-FRACTION-DIGITS  ::  row.cashback.toLocaleString("en-US")',
    ],
    [
      "an inline formatter at default decimals",
      'MONEY-FRACTION-DIGITS  ::  Intl.NumberFormat("en-GB")',
    ],
    [
      "a kept formatter at default decimals",
      'MONEY-FRACTION-DIGITS  ::  Intl.NumberFormat("de-DE")',
    ],
    [
      "whole satang printed as baht",
      "MONEY-TO-FIXED  ::  cutMoneyToMinor(row.amount).toFixed(2)",
    ],
    [
      'code after accept="image/*"',
      "MONEY-TO-FIXED  ::  row.amount.toFixed(1)",
    ],
    ["a guard-ok inside a string", "MONEY-TO-FIXED  ::  row.amount.toFixed(3)"],
    [
      "a date in the viewer's zone",
      "VIEWER-ZONE-DATE  ::  row.createdAt.toLocaleDateString(",
    ],
    [
      "a date toLocaleString",
      "VIEWER-ZONE-DATE  ::  row.createdAt.toLocaleString(",
    ],
    [
      "a DateTimeFormat in the viewer's zone",
      "VIEWER-ZONE-DATE  ::  Intl.DateTimeFormat(",
    ],
    [
      "new Date(x).toLocaleString()",
      "VIEWER-ZONE-DATE  ::  new Date(row.createdAt).toLocaleString(",
    ],
    [
      "date options on a value not named for a date",
      'VIEWER-ZONE-DATE  ::  row.opened.toLocaleString("en-GB", { day: "2-digit" })',
    ],
    [
      "Bangkok on one branch only",
      'VIEWER-ZONE-DATE  ::  row.createdAt.toLocaleTimeString("en-GB", { timeZone: isBangkok',
    ],
    ["a raw duration", "RAW-MOTION  ::  duration-200"],
    ["a raw curve", "RAW-MOTION  ::  ease-out"],
    [
      "a raw duration behind a variant",
      "RAW-MOTION  ::  hover:duration-[250ms]",
    ],
    ["a raw curve behind a variant", "RAW-MOTION  ::  motion-safe:ease-in-out"],
    ["an arbitrary curve", "RAW-MOTION  ::  ease-[cubic-bezier(0.4,0,0.2,1)]"],
    ["a duration from a variable", "RAW-MOTION  ::  duration-(--panel-speed)"],
    [
      "an arbitrary transition property",
      "RAW-MOTION  ::  [transition-duration:300ms]",
    ],
    ["a raw duration on every child", "RAW-MOTION  ::  *:duration-200"],
    ["a raw curve on every descendant", "RAW-MOTION  ::  **:ease-out"],
    [
      "a raw duration behind a nested-bracket variant",
      "RAW-MOTION  ::  has-[[data-open]]:duration-300",
    ],
    [
      "a raw curve behind a named group with a nested bracket",
      "RAW-MOTION  ::  group-has-[[aria-expanded=true]]:ease-in",
    ],
  ])("given %s > then it exits 1 and names it", (_label, expected) => {
    const result = runGateOnce(fixture("offenders.tsx"));

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(expected);
  });

  it("given an own QueryClient, aliased or namespaced > then it exits 1 and points at the app's client", () => {
    const result = runGate(fixture("offenders.test.tsx"));

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("TEST-QUERY-CLIENT  ::  new QueryClient(");
    expect(result.stderr).toContain("TEST-QUERY-CLIENT  ::  new QC()");
    expect(result.stderr).toContain(
      "TEST-QUERY-CLIENT  ::  new RQ.QueryClient()",
    );
    expect(result.stderr).toContain("makeTestQueryClient()");
  });

  it("given raw motion > then it points at the kit's motion utilities", () => {
    expect(runGateOnce(fixture("offenders.tsx")).stderr).toContain(
      "use duration-ggc-* and ease-ggc-*",
    );
  });

  /**
   * #5709 review round 1, L1: the kit's durations and curves shorten and
   * straighten motion under reduced motion, but only `transition-ggc` stops
   * movement. Tailwind's `transition-transform` on a kit duration still
   * slides, so the gate must not say the duration utilities alone are enough.
   */
  it("given a failure > then it says only transition-ggc stops movement, and what Tailwind's transitions need", () => {
    const { stderr } = runGateOnce(fixture("offenders.tsx"));
    expect(stderr).not.toContain("which respect reduced motion");
    expect(stderr).toContain(
      "only transition-ggc stops movement under reduced motion",
    );
    expect(stderr).toContain("motion-reduce:transition-none");
  });

  it("given a failure > then it says how to suppress a correct exception", () => {
    expect(runGateOnce(fixture("offenders.tsx")).stderr).toContain(
      "// guard-ok: <rule> <reason>",
    );
  });

  it.each([
    ["a bare guard-ok", ":11  BAD-SUPPRESSION", "names no rule"],
    ["an unknown rule", ":13  BAD-SUPPRESSION", "names no rule"],
    ["no reason", ":15  BAD-SUPPRESSION", "gives no reason"],
    [
      "the wrong rule for the line",
      ":17  BAD-SUPPRESSION",
      "covers no viewer-zone-date finding on line 18",
    ],
    [
      "nothing to suppress",
      ":23  BAD-SUPPRESSION",
      "covers no money-math-round finding on line 24",
    ],
  ])("given %s > then the guard-ok itself fails", (_label, where, problem) => {
    const result = runGateOnce(fixture("bad-suppressions.tsx"));

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(where);
    expect(result.stderr).toContain(problem);
    // None of the malformed hatches hides the finding below it.
    expect(result.stderr).toContain("4 finding(s) in 1 file(s)");
  });

  /**
   * The hatch alone fails the build (#5318 round 3 L1). The fixture above also
   * holds real findings, so its exit code says nothing about the hatches.
   */
  it.each([
    [
      "an unused guard-ok",
      "unused-hatch.tsx",
      "covers no money-to-fixed finding on line 11",
    ],
    ["a malformed guard-ok", "malformed-hatch.tsx", "gives no reason"],
  ])(
    "given %s and no finding at all > then it exits 1 on the hatch alone",
    (_label, name, problem) => {
      const result = runGate(fixture(name));

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(":10  BAD-SUPPRESSION");
      expect(result.stderr).toContain(problem);
      expect(result.stderr).not.toContain("finding(s) in");
      expect(result.stdout).toBe("");
    },
  );

  /**
   * The over-reach guard: a cut amount printed with toFixed, counts, percents
   * and points, `accept="image/*"`, Bangkok-pinned dates (literal, constant
   * and options variable), a suppressed UTC label and the app's query client,
   * every shape most likely to be caught by a rule that is too broad.
   */
  it("given fixtures that obey the guards > then it exits 0 and says nothing", () => {
    const result = runGate(fixture("clean.tsx"), fixture("clean.test.tsx"));

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(
      "2 file(s) clean, 1 suppressed by guard-ok",
    );
  });

  /**
   * The whole tree is about 800 files: 9 s alone and 15 s inside the parallel
   * suite on a loaded machine (#5318 round 3 L6), so it gets twice the
   * suite's 30 s budget. `lint:ci` runs the same gate; this test pins that the
   * committed tree and baseline agree, which a fixture cannot.
   */
  it(
    "given the whole redesign tree > then it is green and reports the work remaining",
    { timeout: 60_000 },
    () => {
      const result = runGate();

      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toMatch(/known finding\(s\) still to fix/);
    },
  );
});

describe("check-redesign-guards baseline", () => {
  let dir = "";
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = "";
  });

  const copy = {
    file: "lint-fixtures/redesign-guards/duplicate.test.tsx",
    rule: "test-query-client",
    token: "new QueryClient()",
  };

  it("given a second copy of a known finding > then the second copy still fails", () => {
    dir = mkdtempSync(join(tmpdir(), "redesign-guards-"));
    const file = join(dir, "baseline.json");
    writeFileSync(file, JSON.stringify({ findings: [copy] }));
    const one = runGate("--baseline", file, fixture("duplicate.test.tsx"));
    expect(one.status).toBe(1);
    expect(one.stderr).toContain("1 finding(s) in 1 file(s)");

    writeFileSync(file, JSON.stringify({ findings: [copy, copy] }));
    expect(
      runGate("--baseline", file, fixture("duplicate.test.tsx")).status,
    ).toBe(0);
  });

  /**
   * The ratchet: `--allow-new` can add entries, so the size is pinned here as
   * well, where a reviewer sees it change. Lower the cap when a fix shrinks the
   * baseline; never raise it.
   */
  it("given the committed baseline > then it holds no more findings than when the gate landed", () => {
    const committed = JSON.parse(
      readFileSync(
        resolve(adminRoot, "scripts/redesign-guards-baseline.json"),
        "utf8",
      ),
    ) as { findings: unknown[] };
    expect(committed.findings.length).toBeLessThanOrEqual(BASELINE_AT_MOST);
  });
});

describe("check-redesign-guards --update-baseline", () => {
  let dir = "";
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = "";
  });

  function tempBaseline(findings: unknown[]) {
    dir = mkdtempSync(join(tmpdir(), "redesign-guards-"));
    const file = join(dir, "baseline.json");
    writeFileSync(file, JSON.stringify({ findings }));
    return file;
  }
  const entries = (file: string) =>
    (JSON.parse(readFileSync(file, "utf8")) as { findings: unknown[] })
      .findings;

  it("given new findings > then it refuses to add them and leaves the baseline alone", () => {
    const file = tempBaseline([]);
    const result = runGate(
      "--update-baseline",
      "--baseline",
      file,
      fixture("offenders.test.tsx"),
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Not added to the baseline");
    expect(entries(file)).toEqual([]);
  });

  it("given --allow-new > then it adds them, and a later update only removes what was fixed", () => {
    const file = tempBaseline([]);
    expect(
      runGate(
        "--update-baseline",
        "--allow-new",
        "--baseline",
        file,
        fixture("offenders.test.tsx"),
      ).status,
    ).toBe(0);
    expect(entries(file)).toHaveLength(3);

    // A fixed finding still in the baseline is stale, and the gate says so.
    const fixed = {
      file: "lint-fixtures/redesign-guards/offenders.test.tsx",
      rule: "test-query-client",
      token: "new QueryClient(1)",
    };
    writeFileSync(
      file,
      JSON.stringify({ findings: [...entries(file), fixed] }),
    );
    const stale = runGate("--baseline", file, fixture("offenders.test.tsx"));
    expect(stale.status).toBe(1);
    expect(stale.stderr).toContain("stale baseline");

    const update = runGate(
      "--update-baseline",
      "--baseline",
      file,
      fixture("offenders.test.tsx"),
    );
    expect(update.status).toBe(0);
    expect(update.stdout).toContain("(1 removed, 0 added)");
    expect(entries(file)).toHaveLength(3);
    expect(
      runGate("--baseline", file, fixture("offenders.test.tsx")).status,
    ).toBe(0);
  });
});

describe("scanSource", () => {
  const rules = (source: string, file = "src/redesign/x/model.ts") =>
    scanSource(source, file).findings.map((f) => f.rule);

  it("given the kit formatter's own file > then a rounding Intl money formatter is still caught", () => {
    const source =
      'const MONEY = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2 });';
    expect(rules(source, "src/redesign/format.ts")).toEqual([
      "money-fraction-digits",
    ]);
    expect(rules(source)).toEqual(["money-fraction-digits"]);
  });

  it("given a formatter kept under a name > then what its format calls print decides money", () => {
    const kept =
      'const TWO_DP = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });\n';
    expect(rules(`${kept}TWO_DP.format(row.payout);`)).toEqual([
      "money-fraction-digits",
    ]);
    expect(rules(`${kept}TWO_DP.formatToParts(row.payout);`)).toEqual([
      "money-fraction-digits",
    ]);
    expect(rules(`${kept}TWO_DP.format(row.rate);`)).toEqual([]);
    expect(rules(`${kept}TWO_DP?.formatRange(row.payout, row.cap);`)).toEqual([
      "money-fraction-digits",
    ]);
    // Another formatter whose name merely ends the same way.
    expect(rules(`${kept}ALSO_TWO_DP.format(row.payout);`)).toEqual([]);
    expect(
      rules(
        'const $fmt = new Intl.NumberFormat("en-US");\n$fmt.format(row.amount);',
      ),
    ).toEqual(["money-fraction-digits"]);
  });

  it("given money at Intl's default decimals > then it is caught, and counts and dates are not", () => {
    expect(rules('row.amount.toLocaleString("en-US");')).toEqual([
      "money-fraction-digits",
    ]);
    expect(rules("new Intl.NumberFormat().format(total_thb);")).toEqual([
      "money-fraction-digits",
    ]);
    expect(rules("(row.amount / 100).toLocaleString();")).toEqual([
      "money-fraction-digits",
    ]);
    expect(rules("Number(row.payout ?? 0).toLocaleString();")).toEqual([
      "money-fraction-digits",
    ]);
    expect(
      rules('const MONEY = new Intl.NumberFormat("en-US");', "src/x.ts"),
    ).toEqual(["money-fraction-digits"]);
    expect(rules('row.rewards.length.toLocaleString("en-US");')).toEqual([]);
    // A count of programmes that prohibit cashback is a count.
    expect(
      rules('data.counts.prohibits_cashback.toLocaleString("en-US");'),
    ).toEqual([]);
    expect(rules('(bytes / KB).toLocaleString("en-US");')).toEqual([]);
    expect(rules("prizes.size.toLocaleString();")).toEqual([]);
    expect(rules("row.payoutDate.toLocaleString();")).toEqual([
      "viewer-zone-date",
    ]);
  });

  it("given a Bangkok zone > then only the zone as the whole value passes", () => {
    const zone = (value: string) =>
      rules(
        `row.createdAt.toLocaleDateString("en-GB", { timeZone: ${value} });`,
      );
    expect(zone('"Asia/Bangkok"')).toEqual([]);
    expect(zone("BANGKOK_TIMEZONE")).toEqual([]);
    expect(zone("contracts.BANGKOK_TIMEZONE")).toEqual([]);
    expect(zone('isBangkok ? "Asia/Bangkok" : undefined')).toEqual([
      "viewer-zone-date",
    ]);
    expect(zone("BANGKOK_TIMEZONE || viewerZone")).toEqual([
      "viewer-zone-date",
    ]);
    expect(zone("viewerZone ?? BANGKOK_TIMEZONE")).toEqual([
      "viewer-zone-date",
    ]);
  });

  /**
   * A name is Bangkok's zone only when it is named for nothing else: "bangkok"
   * first, then at most the words time, zone, timezone or tz (#5318 round 3
   * L2, round 2 L6). Any other name, a name that merely holds "bangkok", and
   * any other literal leave the day in the viewer's zone or somewhere else.
   */
  it.each([
    ["BANGKOK", []],
    ["BANGKOK_TZ", []],
    ["bangkokTimeZone", []],
    ["contracts.BANGKOK_TIME_ZONE", []],
    ["viewerZone", ["viewer-zone-date"]],
    ['"UTC"', ["viewer-zone-date"]],
    ['"Asia/Bangkok2"', ["viewer-zone-date"]],
    ["isBangkok", ["viewer-zone-date"]],
    ["notBangkok", ["viewer-zone-date"]],
    ["bangkokOffsetHours", ["viewer-zone-date"]],
    ["bangkok.viewerZone", ["viewer-zone-date"]],
  ])("given timeZone: %s > then %j", (value, expected) => {
    expect(
      rules(
        `row.createdAt.toLocaleDateString("en-GB", { timeZone: ${value} });`,
      ),
    ).toEqual(expected);
    expect(
      rules(
        `new Intl.DateTimeFormat("en-GB", { timeZone: ${value}, day: "2-digit" });`,
      ),
    ).toEqual(expected);
  });

  /**
   * Prettier breaks a long chain before the dot, so the receiver is read across
   * the line break (#5318 round 3 L3).
   */
  it.each([
    ["Number(row.payoutAmount)\n  .toFixed(2)", ["money-to-fixed"]],
    ["row\n  .payout\n  .toFixed(2)", ["money-to-fixed"]],
    ["row.payout // the payout\n  .toFixed(2)", ["money-to-fixed"]],
    ["cutMoney2(row.payout)\n  .toFixed(2)", []],
    [
      'Number(row.payout)\n  .toLocaleString("en-US")',
      ["money-fraction-digits"],
    ],
    ["row.rewards\n  .length\n  .toLocaleString()", []],
    ['row.createdAt\n  .toLocaleString("en-GB")', ["viewer-zone-date"]],
    [
      'new Date(row.createdAt)\n  .toLocaleString("en-GB")',
      ["viewer-zone-date"],
    ],
    ['row.count\n  .toLocaleString("en-US")', []],
  ])(
    "given a chain broken before the dot: %j > then %j",
    (source, expected) => {
      expect(rules(source)).toEqual(expected);
    },
  );

  it("given a broken chain > then the finding's text reads as the call, not the layout", () => {
    expect(
      scanSource(
        "Number(row.payout)\n  .toFixed(2);",
        "src/redesign/x/model.ts",
      ).findings[0]?.token,
    ).toBe("Number(row.payout).toFixed(2)");
  });

  it("given a test file > then the money rules stay quiet and the query client rule runs", () => {
    const source =
      "const c = new QueryClient(); const s = row.amount.toFixed(2);";
    expect(rules(source, "src/redesign/x/Page.test.tsx")).toEqual([
      "test-query-client",
    ]);
    expect(rules(source)).toEqual(["test-query-client", "money-to-fixed"]);
  });

  it("given names that only look like money or dates > then nothing", () => {
    expect(
      rules(
        "feed.toFixed(1); coffee.toFixed(1); pathBase.toFixed(1); counts.update.toLocaleString(); priceInPoints.toFixed(0); feePercent.toFixed(1);",
      ),
    ).toEqual([]);
  });

  it("given a cut first > then only toFixed(2) merely prints it", () => {
    expect(rules("cutMoney2(row.amount).toFixed(2)")).toEqual([]);
    expect(rules("cutMoney2(row.amount).toFixed(0)")).toEqual([
      "money-to-fixed",
    ]);
    // Whole satang printed as baht: 12.34 would read "1234.00".
    expect(rules("cutMoneyToMinor(row.amount).toFixed(2)")).toEqual([
      "money-to-fixed",
    ]);
    expect(rules("sumMoneyLines(row.amounts).toFixed(2)")).toEqual([]);
    expect(rules("Number(row.amount).toFixed(2)")).toEqual(["money-to-fixed"]);
    expect(rules("(satang / 100).toFixed(2)")).toEqual(["money-to-fixed"]);
    expect(rules("(row.max_cap).toFixed(2)")).toEqual(["money-to-fixed"]);
  });

  it("given a guard-ok > then it covers only its own line or the line right below", () => {
    const twoAbove = [
      "// guard-ok: money-to-fixed a reason of three words",
      "const gap = 1;",
      "const s = row.amount.toFixed(2);",
    ].join("\n");
    const scan = scanSource(twoAbove, "src/redesign/x/model.ts");
    expect(scan.findings.map((f) => f.line)).toEqual([3]);
    expect(scan.badSuppressions).toHaveLength(1);

    const trailing =
      "const s = row.amount.toFixed(2); // guard-ok: money-to-fixed a reason of three words";
    expect(scanSource(trailing, "src/redesign/x/model.ts")).toMatchObject({
      findings: [],
      suppressed: 1,
      badSuppressions: [],
    });

    // A block hatch in front of code covers that code's line, not the next.
    const leading = [
      "/* guard-ok: money-to-fixed a reason of three words */ const s = row.amount.toFixed(2);",
      "const t = row.fee.toFixed(2);",
    ].join("\n");
    const lead = scanSource(leading, "src/redesign/x/model.ts");
    expect(lead.findings.map((f) => f.line)).toEqual([2]);
    expect(lead).toMatchObject({ suppressed: 1, badSuppressions: [] });
  });

  /**
   * A JSX comment needs its braces, so `{/* guard-ok: … *\/}` alone on a line
   * is still a line of its own and covers the line below (#5318 round 3 L7).
   */
  it("given a guard-ok in a JSX comment alone on its line > then it covers the line below", () => {
    const above = [
      "export const A = (row) => (",
      "  <p>",
      "    {/* guard-ok: money-to-fixed a reason of three words */}",
      "    {row.amount.toFixed(2)}",
      "  </p>",
      ");",
    ].join("\n");
    expect(scanSource(above, "src/redesign/x/Row.tsx")).toMatchObject({
      findings: [],
      suppressed: 1,
      badSuppressions: [],
    });

    // Trailing a JSX expression on the same line, it covers that line.
    const trailing = [
      "export const A = (row) => (",
      "  <p>",
      "    {row.amount.toFixed(2)} {/* guard-ok: money-to-fixed a reason of three words */}",
      "  </p>",
      ");",
    ].join("\n");
    expect(scanSource(trailing, "src/redesign/x/Row.tsx")).toMatchObject({
      findings: [],
      suppressed: 1,
      badSuppressions: [],
    });

    // With the finding two lines down, the hatch is unused and names line 4.
    const gap = [
      "export const A = (row) => (",
      "  <p>",
      "    {/* guard-ok: money-to-fixed a reason of three words */}",
      "    <br />",
      "    {row.amount.toFixed(2)}",
      "  </p>",
      ");",
    ].join("\n");
    const scan = scanSource(gap, "src/redesign/x/Row.tsx");
    expect(scan.findings.map((f) => f.line)).toEqual([5]);
    expect(scan.badSuppressions).toEqual([
      expect.objectContaining({
        line: 3,
        problem: "covers no money-to-fixed finding on line 4",
      }),
    ]);
  });

  /**
   * Raw motion (#5709 M1): a duration or a curve that is not the kit's token
   * skips the reduced-motion rule every `duration-ggc-*` and `ease-ggc-*`
   * utility carries. Caught wherever a class string can be: a JSX attribute, a
   * template literal, a call's string argument, behind any variant.
   */
  it("given raw durations and curves > then each class is a raw-motion finding, named as written", () => {
    const source = [
      "export const A = ({ open }) => (",
      '  <div className="transition-transform duration-200 ease-out">',
      '    <span className={`md:duration-[250ms] ${open ? "ease-(--curve)" : "group-hover:ease-linear!"}`} />',
      '    <i className={cn("duration-75", "[transition:opacity_1s]", "!ease-in")} />',
      '    <b className="[transition-timing-function:ease] data-[open]:duration-initial" />',
      "  </div>",
      ");",
    ].join("\n");
    const scan = scanSource(source, "src/redesign/x/Row.tsx");
    expect(scan.findings.map((f) => [f.rule, f.token, f.line])).toEqual([
      ["raw-motion", "duration-200", 2],
      ["raw-motion", "ease-out", 2],
      ["raw-motion", "md:duration-[250ms]", 3],
      ["raw-motion", "ease-(--curve)", 3],
      ["raw-motion", "group-hover:ease-linear!", 3],
      ["raw-motion", "duration-75", 4],
      ["raw-motion", "[transition:opacity_1s]", 4],
      ["raw-motion", "!ease-in", 4],
      ["raw-motion", "[transition-timing-function:ease]", 5],
      ["raw-motion", "data-[open]:duration-initial", 5],
    ]);
  });

  /**
   * #5709 review round 1, L2: Tailwind v4's `*:` (children) and `**:`
   * (descendants) variants, and a bracket variant that holds a bracket of its
   * own (`has-[[data-open]]:`), are variants too.
   */
  it("given raw motion behind *:, **: and nested-bracket variants > then each is a raw-motion finding, named as written", () => {
    const source = [
      "export const B = () => (",
      '  <ul className="*:duration-200 **:ease-out">',
      '    <li className="has-[[data-open]]:duration-300 group-has-[[aria-expanded=true]]:ease-in" />',
      "  </ul>",
      ");",
    ].join("\n");
    const scan = scanSource(source, "src/redesign/x/List.tsx");
    expect(scan.findings.map((f) => [f.rule, f.token, f.line])).toEqual([
      ["raw-motion", "*:duration-200", 2],
      ["raw-motion", "**:ease-out", 2],
      ["raw-motion", "has-[[data-open]]:duration-300", 3],
      ["raw-motion", "group-has-[[aria-expanded=true]]:ease-in", 3],
    ]);
  });

  it("given the kit's motion utilities and words that only look like motion > then nothing", () => {
    expect(
      rules(
        [
          'const a = "transition-ggc duration-ggc-medium ease-ggc-enter hover:ease-ggc-spring";',
          'const b = "motion-reduce:transition-none transition-colors transition-transform";',
          'const copy = "A duration-free plan, with ease-of-use and release-out notes";',
          // The trailing boundary (#5709 review round 1, L3): copy that runs on
          // past a raw value is not that value.
          'const more = "Members ease-into a duration-3x plan; ease-outline, duration-200ms-ish";',
          "const gap = row.duration - 200;",
          "const easeOut = 1; const durationMs = 200;",
        ].join("\n"),
        "src/redesign/x/Row.tsx",
      ),
    ).toEqual([]);
  });

  /**
   * #5709 review round 2, L1: "ease-in" and "ease-out" are English. JSX text
   * between tags is copy and never holds a class, and a string that reads as
   * a sentence (a capital letter, a clause mark, a character no class has) is
   * copy too, unless it sits where classes go. A file name is not a class.
   */
  it("given ease-in, ease-out or a duration in copy > then nothing", () => {
    expect(
      rules(
        [
          "export const C = ({ name }) => (",
          "  <div>",
          "    <p>New members get an ease-in period.</p>",
          "    <p>",
          "      ease-out over a duration-200 window",
          "    </p>",
          '    <img src="/icons/ease-out.svg" alt="A gradual ease-out of the old plan" />',
          '    <span title="Plans ease-in, then ease-out">{"An ease-in period"}</span>',
          "    <i>{`Wait for the ease-out of ${name}.`}</i>",
          "  </div>",
          ");",
          'export const icon = "ease-out.svg";',
          'export const note = "A gradual ease-out of the old plan";',
          'export const thai = "ช่วง ease-in ของสมาชิกใหม่";',
          'export const clause = "members ease-in, then rest";',
        ].join("\n"),
        "src/redesign/x/Copy.tsx",
      ),
    ).toEqual([]);
  });

  it("given raw motion where classes go > then it is still found, even beside a capital or a clause mark", () => {
    const source = [
      "export const D = ({ label }) => (",
      '  <div className="Card duration-200" panelClassName="Panel, ease-out">',
      '    <span className={cn("ease-in Title", label)} />',
      "    <b className={clsx(`Row ease-in-out ${label}`)} />",
      "  </div>",
      ");",
      'export const STYLE = cva("Base duration-300", { variants: { open: { yes: "Open ease-out" } } });',
      'export const PANEL = "translate-x-0 duration-150 ease-out";',
      'export const OPEN = "has-[[data-open]]:duration-300 ease-(--curve)";',
    ].join("\n");
    const scan = scanSource(source, "src/redesign/x/Classes.tsx");
    expect(scan.findings.map((f) => [f.token, f.line])).toEqual([
      ["duration-200", 2],
      ["ease-out", 2],
      ["ease-in", 3],
      ["ease-in-out", 4],
      ["duration-300", 7],
      ["ease-out", 7],
      ["duration-150", 8],
      ["ease-out", 8],
      ["has-[[data-open]]:duration-300", 9],
      ["ease-(--curve)", 9],
    ]);
  });

  /**
   * The accepted false positive: a lowercase string with no capital and no
   * clause mark, outside JSX text, looks like a class list. It takes a
   * `guard-ok: raw-motion`.
   */
  it("given a lowercase string fragment such as 'an ease-in period' > then it is still flagged, a known false positive", () => {
    expect(
      rules(
        'export const fragment = "an ease-in period";',
        "src/redesign/x/Copy.tsx",
      ),
    ).toEqual(["raw-motion"]);
  });

  it("given a test file > then raw-motion stays quiet: a test may name the class it checks", () => {
    expect(
      rules(
        'expect(el.className).not.toContain("duration-200");',
        "src/redesign/x/Row.test.tsx",
      ),
    ).toEqual([]);
  });

  it("given a guard-ok for raw-motion with a reason > then it covers one raw class on its line", () => {
    const source = [
      "// guard-ok: raw-motion the partner's embedded widget keeps its timing",
      'const c = "duration-150";',
      'const d = "duration-150";',
    ].join("\n");
    const scan = scanSource(source, "src/redesign/x/Row.tsx");
    expect(scan.findings.map((f) => f.line)).toEqual([3]);
    expect(scan).toMatchObject({ suppressed: 1, badSuppressions: [] });
  });

  /** One hatch, one finding (#5318 round 3 L8). */
  it("given several findings of one rule on one line > then one guard-ok hides only the first", () => {
    const source = [
      "// guard-ok: money-to-fixed a reason of three words",
      "const s = [row.amount.toFixed(2), row.fee.toFixed(0), row.payout.toFixed(2)];",
    ].join("\n");
    const scan = scanSource(source, "src/redesign/x/model.ts");
    expect(scan.findings.map((f) => f.token)).toEqual([
      "row.fee.toFixed(0)",
      "row.payout.toFixed(2)",
    ]);
    expect(scan.suppressed).toBe(1);
    expect(scan.badSuppressions).toEqual([]);

    // Two hatches, the line above and trailing, cover two findings.
    const two = [
      "// guard-ok: money-to-fixed a reason of three words",
      "const s = [row.amount.toFixed(2), row.fee.toFixed(2)]; // guard-ok: money-to-fixed a second reason here",
    ].join("\n");
    expect(scanSource(two, "src/redesign/x/model.ts")).toMatchObject({
      findings: [],
      suppressed: 2,
      badSuppressions: [],
    });
  });
});

/**
 * Error words (#5710 E1): no "Something went wrong" and no raw axios message
 * in redesign code. Every error says what happened in plain words through the
 * error kit (`src/redesign/ui/errorCases.ts`, `ErrorLine`, `ToastStack`).
 */
describe("check-redesign-guards: error words (#5710)", () => {
  it.each([
    [
      "the generic line in a string",
      'GENERIC-ERROR-COPY  ::  return failed ? "Something went wrong. Please try again." : "";',
    ],
    [
      "the generic line in JSX text, any case",
      "GENERIC-ERROR-COPY  ::  return <p>Oops, something went wrong while saving</p>;",
    ],
    [
      "the generic line in a template",
      "GENERIC-ERROR-COPY  ::  return `Something Went Wrong with ${what}`;",
    ],
    [
      "the app's generic constant",
      "GENERIC-ERROR-COPY  ::  GENERIC_ERROR_MESSAGE",
    ],
    [
      "axios's status English",
      "RAW-ERROR-MESSAGE  ::  `Request failed with status code ${status}`,",
    ],
    ["axios's network English", 'RAW-ERROR-MESSAGE  ::  "Network Error",'],
    [
      "axios's timeout English",
      'RAW-ERROR-MESSAGE  ::  "timeout of 30000ms exceeded",',
    ],
    [
      "any Error's message shown",
      "RAW-ERROR-MESSAGE  ::  instanceof Error ? error.message",
    ],
    [
      "any Error's message shown through &&",
      "RAW-ERROR-MESSAGE  ::  instanceof Error && error.message",
    ],
    ["a cast to Error", "RAW-ERROR-MESSAGE  ::  as Error).message"],
    ["a cast to AxiosError", "RAW-ERROR-MESSAGE  ::  as AxiosError)?.message"],
    [
      "a cast to a message shape",
      "RAW-ERROR-MESSAGE  ::  as { message?: string })?.message",
    ],
    ["a query's error message", "RAW-ERROR-MESSAGE  ::  .error?.message"],
    ["String(err)", "RAW-ERROR-MESSAGE  ::  String(err)"],
    ["an error in a template", "RAW-ERROR-MESSAGE  ::  ${err}"],
    ["err.toString()", "RAW-ERROR-MESSAGE  ::  err.toString()"],
    ["a bare error's message in JSX", "RAW-ERROR-MESSAGE  ::  {error?.message"],
    [
      "an error's message put into state",
      "RAW-ERROR-MESSAGE  ::  setNotice(err.message",
    ],
    [
      "friendlyStatusMessage with a status it may not name",
      "GENERIC-ERROR-COPY  ::  friendlyStatusMessage(status)",
    ],
    [
      "the kit's ErrorLine mounted only once there is an error, by a ternary",
      "ERROR-LINE-MOUNTED  ::  ? <Line",
    ],
    [
      "the kit's ErrorLine mounted only once there is an error, by &&",
      "ERROR-LINE-MOUNTED  ::  && <Line",
    ],
  ])("given %s > then it exits 1 and names it", (_label, expected) => {
    const result = runGateOnce(fixture("error-offenders.tsx"));

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(expected);
  });

  it("given every offender > then each is one finding, the constant's import included, and it points at the kit", () => {
    const result = runGateOnce(fixture("error-offenders.tsx"));

    // 6 generic (the import, a string, JSX text, the constant, a template,
    // a status fallback), 14 raw (3 axios phrases, 11 code shapes) and 2
    // conditional mounts of the kit's ErrorLine.
    expect(result.stderr).toContain("22 finding(s) in 1 file(s)");
    expect(result.stderr).toContain("errorCases.ts");
  });

  it("given comparisons, own error classes, a fallback, names that hold 'error', a guard-ok and a test file > then it exits 0", () => {
    const result = runGate(
      fixture("error-clean.tsx"),
      fixture("error-clean.test.tsx"),
    );

    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "2 file(s) clean, 2 suppressed by guard-ok",
    );
  });

  it("given a message only compared or read further > then nothing", () => {
    const scan = scanSource(
      [
        "const a = (data as { message?: unknown }).message ===",
        "  KNOWN_WORDS;",
        'const b = (error as Error).message.includes("replica set");',
        "const c = query.error?.message !== undefined;",
        "const d = error instanceof Error && error.message == KNOWN;",
        "setOpen(err.message === KNOWN);",
        "const e = { message: error.message.trim() === '' };",
        "const f = <p>{error.message.length}</p>;",
      ].join("\n"),
      "src/redesign/x/model.tsx",
    );
    expect(scan.findings).toEqual([]);
  });

  it("given the kit's ErrorLine under any name, mounted by a condition > then error-line-mounted; kept mounted, or another ErrorLine > nothing (#5710 round 2)", () => {
    const flagged = scanSource(
      [
        'import Inline, { type ErrorLineProps } from "../ui/ErrorLine";',
        "const a = <>{failed || <Inline error={e} />}</>;",
        "const b = <>{e ? (",
        "  <Inline error={e} />",
        ") : null}</>;",
      ].join("\n"),
      "src/redesign/x/Page.tsx",
    );
    expect(flagged.findings.map((f) => f.rule)).toEqual([
      "error-line-mounted",
      "error-line-mounted",
    ]);
    const quiet = scanSource(
      [
        'import Inline from "../ui/ErrorLine";',
        'import { ErrorLine } from "../brands/parts";',
        "const a = <Inline error={e} />;",
        "const b = e ? <ErrorLine>{e}</ErrorLine> : null;",
        "const c = e ? <InlineHint /> : null;",
      ].join("\n"),
      "src/redesign/x/Page.tsx",
    );
    expect(quiet.findings).toEqual([]);
    const test = scanSource(
      [
        'import ErrorLine from "./ErrorLine";',
        "render(<>{e ? <ErrorLine error={e} /> : null}</>);",
      ].join("\n"),
      "src/redesign/ui/x.test.tsx",
    );
    expect(test.findings).toEqual([]);
  });

  it("given the kit's ErrorLine in a ternary's else branch, or imported as `default as` > then error-line-mounted (#5710 round 3)", () => {
    const flagged = scanSource(
      [
        'import Inline from "../ui/ErrorLine";',
        'import { default as Named } from "@/redesign/ui/ErrorLine";',
        "const a = <>{error == null ? null : <Inline error={error} />}</>;",
        "const b = <>{error == null ? null : (",
        "  <Inline error={error} />",
        ")}</>;",
        "const c = <>{error ? <Named error={error} /> : null}</>;",
      ].join("\n"),
      "src/redesign/x/Page.tsx",
    );
    expect(flagged.findings.map((f) => [f.rule, f.line])).toEqual([
      ["error-line-mounted", 3],
      ["error-line-mounted", 4],
      ["error-line-mounted", 7],
    ]);
    // Kept mounted, or a ternary that picks which kit line is drawn: quiet
    // only when no branch draws the kit's line.
    const quiet = scanSource(
      [
        'import { default as Named } from "../ui/ErrorLine";',
        "const a = <Named error={error} />;",
        "const b = { label: 'x' };",
        "const c = open ? <Panel /> : <Other />;",
      ].join("\n"),
      "src/redesign/x/Page.tsx",
    );
    expect(quiet.findings).toEqual([]);
  });

  it("given friendlyStatusMessage > a status it names, or a comparison, is quiet; any other argument is the generic line (#5710 round 2)", () => {
    const scan = scanSource(
      [
        "const a = friendlyStatusMessage(403);",
        "const b = friendlyStatusMessage( 429 );",
        "const c = words === friendlyStatusMessage(answer.status);",
        "const d = words !== friendlyStatusMessage(status) ? words : null;",
        "const e = friendlyStatusMessage(status);",
        "const f = friendlyStatusMessage(500);",
        "const g = friendlyStatusMessage();",
      ].join("\n"),
      "src/redesign/x/model.ts",
    );
    expect(scan.findings.map((f) => [f.rule, f.token])).toEqual([
      ["generic-error-copy", "friendlyStatusMessage(status)"],
      ["generic-error-copy", "friendlyStatusMessage(500)"],
      ["generic-error-copy", "friendlyStatusMessage()"],
    ]);
  });

  it("given the generic line only in a comment > then nothing", () => {
    const scan = scanSource(
      [
        "// Never say Something went wrong; axios says Network Error.",
        "/** `Request failed with status code 500` is axios's, not ours. */",
        "export const x = 1;",
      ].join("\n"),
      "src/redesign/x/model.ts",
    );
    expect(scan.findings).toEqual([]);
  });

  it("given a test file > then the error rules stay quiet and the query client rule still runs", () => {
    const scan = scanSource(
      [
        'const e = new Error("Network Error");',
        'expect(text).not.toContain("Something went wrong");',
        "const c = new QueryClient();",
      ].join("\n"),
      "src/redesign/x/page.test.tsx",
    );
    expect(scan.findings.map((f) => f.rule)).toEqual(["test-query-client"]);
  });
});
