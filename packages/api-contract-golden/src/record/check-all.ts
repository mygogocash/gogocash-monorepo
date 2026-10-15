// The all-suites check (bin/record.ts --all): which committed golden suites to
// re-record, how each run is classified, and the step summary. Pure, with no
// I/O: bin/record.ts does the spawning and the file writes.

const SUITE = /^apps\/[^/]+\/test\/golden\/[^/]+\.suite\.ts$/;
const FIXTURE = /^apps\/[^/]+\/test\/golden\/[^/]+\.golden\.json$/;
const SUMMARY_TITLE = "### API golden: Nest re-record check";

export interface GoldenPair {
  readonly suite: string;
  readonly fixture: string;
}

/** DRIFT is exit 1 (the fixture differs); ERROR is anything else: a recording that failed, or a signal. */
type GoldenVerdict = "PASS" | "DRIFT" | "ERROR";

export interface GoldenCheckResult {
  readonly fixture: string;
  readonly result: GoldenVerdict;
  readonly seconds: number;
  /** For an ERROR only: `exit <status>` or `signal <signal>`. */
  readonly detail: string;
}

export interface GoldenRun {
  readonly status: number | null;
  readonly signal: string | null;
  readonly seconds: number;
  /** Whether the run changed the committed fixture. A check must not write one, so a change is an ERROR whatever the exit status. */
  readonly fixtureChanged: boolean;
}

/**
 * The suite and fixture pairs among the tracked files, sorted by suite. Files
 * that are not golden suites or fixtures are ignored; a golden file outside
 * apps/<workspace>/test/golden/ is a problem, since the check would not look there.
 */
export function planGoldenChecks(tracked: readonly string[]): { pairs: GoldenPair[]; problems: string[] } {
  const problems: string[] = [];
  const suites = new Set<string>();
  const fixtures = new Set<string>();
  for (const path of tracked) {
    if (path.endsWith(".suite.ts")) {
      if (SUITE.test(path)) suites.add(path);
      else problems.push(`${path}: outside apps/<workspace>/test/golden/, where the drift check looks`);
    } else if (path.endsWith(".golden.json")) {
      if (FIXTURE.test(path)) fixtures.add(path);
      else problems.push(`${path}: outside apps/<workspace>/test/golden/, where the drift check looks`);
    }
  }
  const pairs: GoldenPair[] = [];
  for (const suite of [...suites].sort()) {
    const fixture = suite.replace(/\.suite\.ts$/, ".golden.json");
    if (fixtures.has(fixture)) pairs.push({ suite, fixture });
    else problems.push(`${suite}: no committed fixture ${fixture}`);
  }
  for (const fixture of [...fixtures].sort()) {
    const suite = fixture.replace(/\.golden\.json$/, ".suite.ts");
    if (!suites.has(suite)) problems.push(`${fixture}: no committed suite ${suite}`);
  }
  if (suites.size === 0) problems.push("no committed golden suite under apps/*/test/golden/");
  return { pairs, problems };
}

/** The verdict for one recording: exit 0 is PASS, exit 1 is DRIFT, anything else (or a signal) is ERROR. */
export function classifyExit(status: number | null, signal: string | null): GoldenVerdict {
  if (signal === null && status === 0) return "PASS";
  if (signal === null && status === 1) return "DRIFT";
  return "ERROR";
}

/** 1 when any DRIFT (drift is the finding), else 3 when any ERROR, else 0; 2 when nothing ran. */
export function exitCodeFor(results: readonly GoldenCheckResult[]): number {
  if (results.length === 0) return 2;
  if (results.some((result) => result.result === "DRIFT")) return 1;
  if (results.some((result) => result.result === "ERROR")) return 3;
  return 0;
}

/**
 * Whether a run changed the committed fixture, from its bytes before and after
 * (null when the file is absent). A check must not write, so any change counts.
 */
export function fixtureBytesChanged(before: Uint8Array | null, after: Uint8Array | null): boolean {
  if (before === null || after === null) return before !== after;
  return before.length !== after.length || before.some((byte, index) => byte !== after[index]);
}

const CHECK_WROTE = "the check wrote the fixture";

/** Why a run is an ERROR. A changed fixture comes first: it is wrong whatever the exit status. */
function errorDetail(run: GoldenRun): string {
  if (run.fixtureChanged) return CHECK_WROTE;
  return run.signal !== null ? `signal ${run.signal}` : `exit ${run.status}`;
}

/** Runs every pair in order, even after a DRIFT, logging each verdict and reporting it at once. */
export function runGoldenChecks(
  pairs: readonly GoldenPair[],
  runOne: (pair: GoldenPair) => GoldenRun,
  log: (line: string) => void,
  onResult: (result: GoldenCheckResult) => void = () => undefined,
): GoldenCheckResult[] {
  const results: GoldenCheckResult[] = [];
  for (const pair of pairs) {
    const run = runOne(pair);
    const result: GoldenVerdict = run.fixtureChanged ? "ERROR" : classifyExit(run.status, run.signal);
    const seconds = Math.round(run.seconds);
    const detail = result === "ERROR" ? errorDetail(run) : "";
    log(result === "ERROR" ? `golden-check: ERROR ${pair.fixture} (${detail}, ${seconds}s)` : `golden-check: ${result} ${pair.fixture} (${seconds}s)`);
    const entry: GoldenCheckResult = { fixture: pair.fixture, result, seconds, detail };
    results.push(entry);
    onResult(entry);
  }
  return results;
}

/** The only variables a re-check's child is given. The recorder builds the API's own environment from scratch. */
const RECHECK_ENV = ["PATH", "HOME", "GOLDEN_MONGOD_BINARY"] as const;

/** Where a re-check runs: the node binary, this script, the repo root, and the parent's environment. */
interface RecheckHost {
  readonly execPath: string;
  readonly script: string;
  readonly root: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** A re-check as spawnSync arguments. */
interface RecheckCommand {
  readonly file: string;
  readonly args: string[];
  readonly options: {
    readonly cwd: string;
    readonly stdio: "inherit";
    readonly env: Record<string, string>;
    readonly timeout: number;
    readonly killSignal: "SIGKILL";
  };
}

/**
 * One re-check: this script, in check mode (`--check` last), on one pair, from
 * the repo root. The child is killed after five minutes, with SIGKILL.
 */
export function recheckCommand(pair: GoldenPair, host: RecheckHost): RecheckCommand {
  const env: Record<string, string> = {};
  for (const name of RECHECK_ENV) {
    const value = host.env[name];
    if (value !== undefined) env[name] = value;
  }
  return {
    file: host.execPath,
    args: [host.script, "--suite", pair.suite, "--out", pair.fixture, "--check"],
    options: { cwd: host.root, stdio: "inherit", env, timeout: 300_000, killSignal: "SIGKILL" },
  };
}

/** The I/O of --all, passed in so the flow itself stays pure. */
interface AllChecksIo {
  readonly recheck: (pair: GoldenPair) => GoldenRun;
  readonly log: (line: string) => void;
  /** Appends to the step summary. */
  readonly append: (text: string) => void;
}

const REDRECORD_HINT =
  "golden-check: re-record each DRIFT fixture with packages/api-contract-golden/bin/record.ts, review its diff, and port the change to the Worker in the same PR (approved program §5)";

/**
 * The --all check once the plan and the preflight pass: the summary header,
 * then each suite in order with its row written as it ends (so the rows
 * survive a job-level timeout), the closing lines and the footer. Returns the
 * exit code.
 */
export function runAllChecks(pairs: readonly GoldenPair[], io: AllChecksIo): number {
  io.append(summaryHeader());
  const results = runGoldenChecks(pairs, io.recheck, io.log, (result) => io.append(summaryRow(result)));
  const matched = results.filter((result) => result.result === "PASS").length;
  io.log(`golden-check: ${matched}/${results.length} fixtures match a fresh recording of Nest`);
  if (results.some((result) => result.result === "DRIFT")) io.log(REDRECORD_HINT);
  io.append(summaryFooter(results));
  return exitCodeFor(results);
}

export function summaryHeader(): string {
  return `${SUMMARY_TITLE}\n\n| Fixture | Result | Seconds |\n| --- | --- | --- |\n`;
}

export function summaryRow(result: GoldenCheckResult): string {
  const verdict = result.result === "ERROR" ? `ERROR (${result.detail})` : result.result;
  return `| \`${result.fixture}\` | ${verdict} | ${result.seconds} |\n`;
}

export function summaryFooter(results: readonly GoldenCheckResult[]): string {
  const matched = results.filter((result) => result.result === "PASS").length;
  return `\n${matched}/${results.length} fixtures match a fresh recording of Nest.\n`;
}

export function summaryNotRun(message: string): string {
  return `${SUMMARY_TITLE}\n\nNot run: ${message}\n`;
}
