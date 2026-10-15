// Records a golden suite from the real API (README.md, "Recording").
//
//   node packages/api-contract-golden/bin/record.ts --suite <suite.ts> --out <fixture.json>
//   node packages/api-contract-golden/bin/record.ts --suite <suite.ts> --out <fixture.json> --check
//   node packages/api-contract-golden/bin/record.ts --all --check [--summary <file>]
//   node packages/api-contract-golden/bin/record.ts --all --list
//
// Exit codes: 0 recorded, or the committed fixture matches a fresh recording;
// 1 DRIFT, the committed fixture differs (`golden: drift:` lines say where);
// 2 usage, or the committed fixture cannot be read or parsed; 3 the recording
// itself failed (for example no mongod 8.0.28). A recording takes about 12 s.
// It needs a local mongod 8.0.28 (GOLDEN_MONGOD_BINARY, or
// ~/.cache/mongodb-binaries).
//
// --all re-checks every committed suite (apps/*/test/golden/*.suite.ts) by
// running this script in check mode on each one. Its exit code is 1 when any
// fixture drifts, else 3 when any check fails to run, else 0.
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { type GoldenFixture, type GoldenSuite, parseGoldenFixture } from "../src/fixture.ts";
import {
  type GoldenPair,
  type GoldenRun,
  exitCodeFor,
  planGoldenChecks,
  runGoldenChecks,
  summaryFooter,
  summaryHeader,
  summaryNotRun,
  summaryRow,
} from "../src/record/check-all.ts";
import { locateDrift } from "../src/record/drift.ts";
import { checkMongodBinary } from "../src/record/mongod.ts";
import { recordSuite } from "../src/record/recorder.ts";

const USAGE = [
  "usage: record.ts --suite <suite.ts> --out <fixture.json> [--check]",
  "       record.ts --all --check [--summary <file>]",
  "       record.ts --all --list",
].join("\n");

const root = fileURLToPath(new URL("../../../", import.meta.url));
const self = fileURLToPath(import.meta.url);

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function parseOptions() {
  try {
    return parseArgs({
      options: {
        suite: { type: "string" },
        out: { type: "string" },
        check: { type: "boolean", default: false },
        all: { type: "boolean", default: false },
        list: { type: "boolean", default: false },
        summary: { type: "string" },
      },
    }).values;
  } catch {
    console.error(USAGE);
    process.exit(2);
  }
}

/** The committed fixture, read and parsed before anything is recorded: exit 2 when it cannot be. */
function readCommitted(out: string): { text: string; fixture: GoldenFixture } {
  let text: string;
  try {
    text = readFileSync(resolve(out), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") console.error(`golden: ${out}: no committed fixture to check`);
    else console.error(`golden: ${out}: cannot read: ${reason(error)}`);
    process.exit(2);
  }
  try {
    return { text, fixture: parseGoldenFixture(JSON.parse(text)) };
  } catch (error) {
    console.error(`golden: ${out}: not a golden fixture: ${reason(error)}`);
    process.exit(2);
  }
}

/** Appends to the step summary. A failed write is reported and the run goes on: the exit code is the gate. */
function appendSummary(file: string | undefined, text: string): void {
  if (file === undefined) return;
  try {
    appendFileSync(file, text);
  } catch (error) {
    console.error(`golden-check: warning: cannot write the summary: ${reason(error)}`);
  }
}

/** The committed golden suites, listed by git. Exit 2 when git cannot list them. */
function committedPlan(): { pairs: GoldenPair[]; problems: string[] } {
  const listed = spawnSync("git", ["ls-files", "-z", "--", "*.suite.ts", "*.golden.json"], { cwd: root, encoding: "utf8" });
  if (listed.status !== 0) {
    const detail = (listed.stderr ?? "").split("\n").find((line) => line.trim() !== "") ?? listed.error?.message ?? "git failed";
    console.error(`golden-check: cannot list the committed suites: ${detail}`);
    process.exit(2);
  }
  return planGoldenChecks(listed.stdout.split("\0").filter((path) => path !== ""));
}

/** One suite, re-checked by this script in check mode from the repo root. Only PATH, HOME and GOLDEN_MONGOD_BINARY are passed on. */
function recheck(pair: GoldenPair): GoldenRun {
  const env: NodeJS.ProcessEnv = {};
  for (const name of ["PATH", "HOME", "GOLDEN_MONGOD_BINARY"]) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  const started = performance.now();
  const run = spawnSync(process.execPath, [self, "--suite", pair.suite, "--out", pair.fixture, "--check"], {
    cwd: root,
    stdio: "inherit",
    env,
    timeout: 300_000,
    killSignal: "SIGKILL",
  });
  return { status: run.status, signal: run.signal, seconds: (performance.now() - started) / 1000 };
}

/** --all --list, or --all --check: every committed suite. Returns the exit code. */
function allSuites(list: boolean, summary: string | undefined): number {
  const plan = committedPlan();
  if (plan.problems.length > 0) {
    for (const problem of plan.problems) console.error(`golden-check: ${problem}`);
    appendSummary(summary, summaryNotRun(plan.problems.join("; ")));
    return 2;
  }
  if (list) {
    for (const pair of plan.pairs) console.log(`${pair.suite}\t${pair.fixture}`);
    return 0;
  }
  try {
    checkMongodBinary();
  } catch (error) {
    console.error(`golden-check: ${reason(error)}`);
    appendSummary(summary, summaryNotRun(reason(error)));
    return 3;
  }
  appendSummary(summary, summaryHeader());
  const results = runGoldenChecks(plan.pairs, recheck, (line) => console.log(line), (result) => appendSummary(summary, summaryRow(result)));
  const matched = results.filter((result) => result.result === "PASS").length;
  console.log(`golden-check: ${matched}/${results.length} fixtures match a fresh recording of Nest`);
  if (results.some((result) => result.result === "DRIFT")) {
    console.log(
      "golden-check: re-record each DRIFT fixture with packages/api-contract-golden/bin/record.ts, review its diff, and port the change to the Worker in the same PR (approved program §5)",
    );
  }
  appendSummary(summary, summaryFooter(results));
  return exitCodeFor(results);
}

const values = parseOptions();
const suitePath = values.suite;
const out = values.out;

if (values.all) {
  const listing = values.list && !values.check && values.summary === undefined && suitePath === undefined && out === undefined;
  const checking = values.check && !values.list && suitePath === undefined && out === undefined;
  if (!listing && !checking) {
    console.error(USAGE);
    process.exit(2);
  }
  try {
    process.exit(allSuites(values.list, values.summary));
  } catch (error) {
    console.error(`golden-check: ${reason(error)}`);
    process.exit(3);
  }
}

// The single-recording form only. Any other combination is a usage error, so
// no fixture is written by accident.
if (suitePath === undefined || out === undefined || values.list || values.summary !== undefined) {
  console.error(USAGE);
  process.exit(2);
}

const committed = values.check ? readCommitted(out) : undefined;
const apiDir = fileURLToPath(new URL("../../../apps/api/", import.meta.url));
// An error that escapes the try below (an 'error' event with no listener, an unhandled rejection)
// would exit 1 by Node's default, and --all reads 1 as DRIFT. Here it is a failed recording: exit 3.
const recordingFailed = (error: unknown): never => {
  console.error(`golden: recording failed: ${reason(error)}`);
  process.exit(3);
};
process.on("uncaughtException", recordingFailed);
process.on("unhandledRejection", recordingFailed);
let fixture: GoldenFixture;
try {
  const suite = ((await import(pathToFileURL(resolve(suitePath)).href)) as { default: GoldenSuite }).default;
  fixture = await recordSuite(suite, apiDir, (line) => console.log(`golden: ${line}`));
} catch (error) {
  console.error(`golden: recording failed: ${reason(error)}`);
  process.exit(3);
}

const text = `${JSON.stringify(fixture, null, 2)}\n`;
if (committed !== undefined) {
  if (committed.text !== text) {
    for (const line of locateDrift(committed.fixture, fixture)) console.error(`golden: drift: ${line}`);
    console.error(`golden: ${out} differs from a fresh recording; re-record it and review the diff`);
    process.exit(1);
  }
  console.log(`golden: ${out} matches a fresh recording`);
} else {
  writeFileSync(resolve(out), text);
  console.log(`golden: wrote ${out} (${fixture.scenarios.length} scenarios, ${fixture.scenarios.reduce((n, s) => n + s.exchanges.length, 0)} exchanges)`);
}
process.exit(0);
