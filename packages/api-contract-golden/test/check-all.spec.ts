import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  classifyExit,
  exitCodeFor,
  type GoldenCheckResult,
  type GoldenPair,
  fixtureBytesChanged,
  planGoldenChecks,
  recheckCommand,
  runAllChecks,
  runGoldenChecks,
  summaryFooter,
  summaryHeader,
  summaryNotRun,
  summaryRow,
} from "../src/record/check-all.ts";

const RECORD = fileURLToPath(new URL("../bin/record.ts", import.meta.url));
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

const pass = (fixture: string, seconds = 12): GoldenCheckResult => ({ fixture, result: "PASS", seconds, detail: "" });
const drift = (fixture: string, seconds = 13): GoldenCheckResult => ({ fixture, result: "DRIFT", seconds, detail: "" });
const failed = (fixture: string, detail: string, seconds = 12): GoldenCheckResult => ({ fixture, result: "ERROR", seconds, detail });
const pairOf = (name: string): GoldenPair => ({ suite: `apps/${name}/test/golden/${name}.suite.ts`, fixture: `apps/${name}/test/golden/${name}.golden.json` });

describe("planGoldenChecks", () => {
  it("pairs every committed suite with its fixture, sorted by suite, and ignores helpers", () => {
    const plan = planGoldenChecks([
      "apps/b/test/golden/y.suite.ts",
      "apps/b/test/golden/y.golden.json",
      "apps/a/test/golden/x.suite.ts",
      "apps/a/test/golden/x.golden.json",
      "apps/admin-api/test/golden/kit.ts",
      "apps/admin-api/test/golden/countries-iso3166.data.json",
      "apps/admin-api/test/countries.golden.spec.ts",
    ]);
    expect(plan.pairs).toEqual([
      { suite: "apps/a/test/golden/x.suite.ts", fixture: "apps/a/test/golden/x.golden.json" },
      { suite: "apps/b/test/golden/y.suite.ts", fixture: "apps/b/test/golden/y.golden.json" },
    ]);
    expect(plan.problems).toEqual([]);
  });

  it("reports a suite with no committed fixture, verbatim", () => {
    expect(planGoldenChecks(["apps/x/test/golden/a.suite.ts"]).problems).toContain(
      "apps/x/test/golden/a.suite.ts: no committed fixture apps/x/test/golden/a.golden.json",
    );
  });

  it("reports a fixture with no committed suite, verbatim", () => {
    expect(planGoldenChecks(["apps/x/test/golden/b.golden.json"]).problems).toContain(
      "apps/x/test/golden/b.golden.json: no committed suite apps/x/test/golden/b.suite.ts",
    );
  });

  it("reports a golden file outside apps/<workspace>/test/golden/, where the drift check does not look", () => {
    const plan = planGoldenChecks(["packages/p/test/golden/c.suite.ts", "apps/x/test/c.golden.json"]);
    expect(plan.problems).toContain("packages/p/test/golden/c.suite.ts: outside apps/<workspace>/test/golden/, where the drift check looks");
    expect(plan.problems).toContain("apps/x/test/c.golden.json: outside apps/<workspace>/test/golden/, where the drift check looks");
  });

  it("reports an empty tree as no committed golden suite", () => {
    expect(planGoldenChecks([])).toEqual({ pairs: [], problems: ["no committed golden suite under apps/*/test/golden/"] });
  });
});

describe("classifyExit", () => {
  it("is PASS for 0, DRIFT for 1, and ERROR for any other status or a signal", () => {
    expect(classifyExit(0, null)).toBe("PASS");
    expect(classifyExit(1, null)).toBe("DRIFT");
    expect(classifyExit(2, null)).toBe("ERROR");
    expect(classifyExit(3, null)).toBe("ERROR");
    expect(classifyExit(null, "SIGKILL")).toBe("ERROR");
  });
});

describe("exitCodeFor", () => {
  it("is 1 for any DRIFT, else 3 for any ERROR, else 0, and 2 when nothing ran", () => {
    expect(exitCodeFor([pass("a"), pass("b")])).toBe(0);
    expect(exitCodeFor([pass("a"), drift("b"), failed("c", "exit 3")])).toBe(1);
    expect(exitCodeFor([pass("a"), failed("c", "exit 3")])).toBe(3);
    expect(exitCodeFor([])).toBe(2);
  });
});

describe("runGoldenChecks", () => {
  it("classifies a run that changed its fixture as ERROR, whatever its exit status, and says why", () => {
    const logged: string[] = [];
    const results = runGoldenChecks([pairOf("a")], () => ({ status: 1, signal: null, seconds: 12, fixtureChanged: true }), (line) => logged.push(line));
    expect(results).toEqual([{ fixture: pairOf("a").fixture, result: "ERROR", seconds: 12, detail: "the check wrote the fixture" }]);
    expect(logged).toEqual(["golden-check: ERROR apps/a/test/golden/a.golden.json (the check wrote the fixture, 12s)"]);
    expect(exitCodeFor(results)).toBe(3);
  });

  it("keeps going after a DRIFT and reports every run, in order", () => {
    const pairs = ["a", "b", "c", "d"].map((name) => ({ suite: `apps/${name}/test/golden/${name}.suite.ts`, fixture: `apps/${name}/test/golden/${name}.golden.json` }));
    const runs = [
      { status: 0, signal: null, seconds: 12.4, fixtureChanged: false },
      { status: 1, signal: null, seconds: 13, fixtureChanged: false },
      { status: 3, signal: null, seconds: 1, fixtureChanged: false },
      { status: null, signal: "SIGKILL", seconds: 300, fixtureChanged: false },
    ];
    let calls = 0;
    const seen: string[] = [];
    const logged: string[] = [];
    const results = runGoldenChecks(
      pairs,
      () => runs[calls++]!,
      (line) => logged.push(line),
      (result) => seen.push(result.fixture),
    );
    expect(calls).toBe(4);
    expect(seen).toEqual(pairs.map((pair) => pair.fixture));
    expect(results.map((result) => result.result)).toEqual(["PASS", "DRIFT", "ERROR", "ERROR"]);
    expect(logged[0]).toMatch(/^golden-check: PASS apps\/a\/test\/golden\/a\.golden\.json \(12s\)$/);
    expect(logged[1]).toMatch(/^golden-check: DRIFT apps\/b\/test\/golden\/b\.golden\.json \(13s\)$/);
    expect(logged[2]).toMatch(/^golden-check: ERROR apps\/c\/test\/golden\/c\.golden\.json \(exit 3, 1s\)$/);
    expect(logged[3]).toMatch(/^golden-check: ERROR apps\/d\/test\/golden\/d\.golden\.json \(signal SIGKILL, 300s\)$/);
  });
});

describe("the step summary", () => {
  it("renders the header, one row per fixture and the footer, exactly", () => {
    const text =
      summaryHeader() +
      summaryRow(pass("apps/a/test/golden/x.golden.json", 12)) +
      summaryRow(drift("apps/a/test/golden/y.golden.json", 13)) +
      summaryFooter([pass("apps/a/test/golden/x.golden.json"), drift("apps/a/test/golden/y.golden.json")]);
    expect(text).toBe(
      "### API golden: Nest re-record check\n\n| Fixture | Result | Seconds |\n| --- | --- | --- |\n" +
        "| `apps/a/test/golden/x.golden.json` | PASS | 12 |\n" +
        "| `apps/a/test/golden/y.golden.json` | DRIFT | 13 |\n" +
        "\n1/2 fixtures match a fresh recording of Nest.\n",
    );
  });

  it("shows an ERROR row with its cause", () => {
    expect(summaryRow(failed("apps/c/test/golden/c.golden.json", "exit 3"))).toBe("| `apps/c/test/golden/c.golden.json` | ERROR (exit 3) | 12 |\n");
  });

  it("says the check did not run, with its message", () => {
    expect(summaryNotRun("m")).toBe("### API golden: Nest re-record check\n\nNot run: m\n");
  });
});

describe("fixtureBytesChanged (the --all write check)", () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  it("is true when the bytes differ, or the fixture appeared or disappeared, and false when they match", () => {
    expect(fixtureBytesChanged(bytes("a"), bytes("a"))).toBe(false);
    expect(fixtureBytesChanged(bytes("a"), bytes("b"))).toBe(true);
    expect(fixtureBytesChanged(bytes("a"), bytes("ab"))).toBe(true);
    expect(fixtureBytesChanged(null, null)).toBe(false);
    expect(fixtureBytesChanged(bytes("a"), null)).toBe(true);
    expect(fixtureBytesChanged(null, bytes("a"))).toBe(true);
  });
});

describe("recheckCommand (the --all child run)", () => {
  const pair = pairOf("x");
  const host = {
    execPath: "/usr/bin/node",
    script: "/repo/packages/api-contract-golden/bin/record.ts",
    root: "/repo",
    env: { PATH: "/bin:/usr/bin", HOME: "/home/ci", GOLDEN_MONGOD_BINARY: "/opt/mongod", TZ: "Asia/Bangkok", GOLDEN_NOW_MS: "1", API_KEY: "live-secret" },
  };

  it("runs this script on the pair in check mode, with --check last", () => {
    const command = recheckCommand(pair, host);
    expect(command.file).toBe("/usr/bin/node");
    expect(command.args).toEqual(["/repo/packages/api-contract-golden/bin/record.ts", "--suite", pair.suite, "--out", pair.fixture, "--check"]);
    expect(command.args.at(-1)).toBe("--check");
  });

  it("passes only PATH, HOME and GOLDEN_MONGOD_BINARY, and only those that are set", () => {
    expect(recheckCommand(pair, host).options.env).toEqual({ PATH: "/bin:/usr/bin", HOME: "/home/ci", GOLDEN_MONGOD_BINARY: "/opt/mongod" });
    expect(Object.keys(recheckCommand(pair, { ...host, env: { PATH: "/bin" } }).options.env)).toEqual(["PATH"]);
  });

  it("runs from the repo root with inherited stdio, and kills a run after 5 minutes with SIGKILL", () => {
    expect(recheckCommand(pair, host).options).toMatchObject({ cwd: "/repo", stdio: "inherit", timeout: 300_000, killSignal: "SIGKILL" });
  });
});

describe("runAllChecks (the --all flow after its preflight)", () => {
  it("writes the header before the first suite, a row as each suite ends, and the footer last", () => {
    const appended: string[] = [];
    const appendedBeforeRun: number[] = [];
    const a = pairOf("a");
    const b = pairOf("b");
    const exit = runAllChecks([a, b], {
      recheck: () => {
        appendedBeforeRun.push(appended.length);
        return { status: 0, signal: null, seconds: 12, fixtureChanged: false };
      },
      log: () => undefined,
      append: (text) => appended.push(text),
    });
    expect(appendedBeforeRun).toEqual([1, 2]);
    expect(appended.join("")).toBe(
      summaryHeader() +
        summaryRow(pass(a.fixture)) +
        summaryRow(pass(b.fixture)) +
        summaryFooter([pass(a.fixture), pass(b.fixture)]),
    );
    expect(exit).toBe(0);
  });

  it("counts the matches, names the re-record step, and exits 1 when a fixture drifted", () => {
    const logged: string[] = [];
    const runs = [
      { status: 0, signal: null, seconds: 12, fixtureChanged: false },
      { status: 1, signal: null, seconds: 13, fixtureChanged: false },
    ];
    let at = 0;
    const exit = runAllChecks([pairOf("a"), pairOf("b")], {
      recheck: () => runs[at++]!,
      log: (line) => logged.push(line),
      append: () => undefined,
    });
    expect(logged).toContain("golden-check: 1/2 fixtures match a fresh recording of Nest");
    expect(logged.some((line) => line.startsWith("golden-check: re-record each DRIFT fixture with packages/api-contract-golden/bin/record.ts"))).toBe(true);
    expect(exit).toBe(1);
  });

  it("names no re-record step when nothing drifted", () => {
    const logged: string[] = [];
    const exit = runAllChecks([pairOf("a")], { recheck: () => ({ status: 0, signal: null, seconds: 12, fixtureChanged: false }), log: (line) => logged.push(line), append: () => undefined });
    expect(logged.some((line) => line.includes("re-record each DRIFT"))).toBe(false);
    expect(exit).toBe(0);
  });
});

describe("record.ts --all (the CLI)", () => {
  it("--list prints one tab-separated suite and fixture per committed golden suite", { timeout: 30_000 }, () => {
    const run = spawnSync(process.execPath, [RECORD, "--all", "--list"], { cwd: ROOT, env: { PATH: process.env.PATH }, encoding: "utf8" });
    expect(run.status, run.stderr).toBe(0);
    const tracked = spawnSync("git", ["ls-files", "--", "apps/*/test/golden/*.suite.ts"], { cwd: ROOT, encoding: "utf8" })
      .stdout.trim()
      .split("\n");
    const lines = run.stdout.trim().split("\n");
    expect(lines).toHaveLength(tracked.length);
    expect(lines).toContain("apps/customer-api/test/golden/countries.suite.ts\tapps/customer-api/test/golden/countries.golden.json");
  });

  it("refuses a missing mongod before any suite runs, and writes the summary", { timeout: 30_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), "golden-check-"));
    try {
      const summary = join(dir, "s.md");
      const run = spawnSync(process.execPath, [RECORD, "--all", "--check", "--summary", summary], {
        cwd: ROOT,
        env: { PATH: process.env.PATH, GOLDEN_MONGOD_BINARY: "/nonexistent/mongod" },
        encoding: "utf8",
      });
      expect(run.status, run.stderr).toBe(3);
      expect(run.stderr).toContain("golden-check: golden: no mongod at /nonexistent/mongod");
      expect(`${run.stdout}${run.stderr}`).not.toMatch(/golden-check: (PASS|DRIFT|ERROR) /);
      expect(readFileSync(summary, "utf8")).toBe(
        summaryNotRun("golden: no mongod at /nonexistent/mongod; set GOLDEN_MONGOD_BINARY to a mongod 8.0.28"),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
