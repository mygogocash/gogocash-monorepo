#!/usr/bin/env node
// K15 (#3017): the harness for spikes S4 (point-in-time restore granularity
// and time) and S5 (branch creation time), which the PlanetScale compare
// provider waits on (src/point/planetscale.ts, README 'UNVERIFIED').
//
//   spike-pitr writer [--count <n>] [--gap-ms <ms>] > markers.json
//   spike-pitr reader --markers <markers.json> --target <ISO 8601 UTC>
//   spike-pitr timer [--interval-ms <ms>] [--timeout-ms <ms>]
//
// writer commits marker transactions on a scratch database (./markers.ts);
// reader judges a branch the founder restored to --target (./reader.ts);
// timer polls until a new or restored branch accepts a session (./timer.ts).
// Usage and the procedure are in apps/migration-compare/README.md.
//
// The connection string comes only from a hidden prompt (./prompt.ts), never
// argv, and must pass the compare's verify-full guard (src/sql/pg-url.ts)
// before any connection; a URL-shaped argument is refused without echo. The
// harness never calls a PlanetScale API: the founder creates and restores
// branches in the console. Output is value-free JSON on stdout: seq numbers,
// LSNs, server times and counts. Errors print a code or a SQLSTATE only.
//
// Exit codes: 0 done (the reader's verdict is in its JSON, whatever it is;
// the timer saw a session); 1 a connection, statement or markers-file
// failure, or the timer's timeout; 2 usage or configuration, refused before
// any connection.

import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

import { connectPg } from "../../src/sql/pg.ts";
import { PgUrlError, verifiedPgUrlFromEnv } from "../../src/sql/pg-url.ts";
import { SqlError, type PgConnection } from "../../src/sql/session.ts";
import { MAX_MARKERS, markersText, parseMarkers, SpikeError, writeMarkers, type Marker } from "./markers.ts";
import { promptHidden } from "./prompt.ts";
import { judgeRestore, parseTarget, readRestored } from "./reader.ts";
import { timeUntilReady } from "./timer.ts";

export const SPIKE_EXIT = { OK: 0, FAILED: 1, USAGE: 2 } as const;

export interface SpikeDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  stdout(line: string): void;
  stderr(line: string): void;
  /** The hidden prompt; its value goes to the URL guard and the driver only. */
  readSecret(label: string): Promise<string>;
  connect(url: string, options: { readonly readOnly: boolean }): Promise<PgConnection>;
  nowMs(): number;
  sleep(ms: number): Promise<void>;
}

const TIMER_SCHEMA = "spike-pitr-timer/v1";
const PROMPT_LABEL = "connection string (hidden)";
/** The name the URL guard's messages give the prompted string. */
const URL_NAME = "the connection string";
const APPLICATION_NAME = "migration-compare-spike-pitr";
const URL_SHAPED = /[a-z][a-z0-9+.-]*:\/\//i;
const WHOLE = /^[0-9]{1,9}$/;

const USAGE =
  "usage: spike-pitr writer [--count <n>] [--gap-ms <ms>] | " +
  "reader --markers <file> --target <YYYY-MM-DDTHH:MM:SS[.ffffff]Z> | " +
  "timer [--interval-ms <ms>] [--timeout-ms <ms>]";

const FLAGS = {
  writer: ["--count", "--gap-ms"],
  reader: ["--markers", "--target"],
  timer: ["--interval-ms", "--timeout-ms"],
} as const;

type Plan =
  | { readonly mode: "writer"; readonly count: number; readonly gapMs: number }
  | { readonly mode: "reader"; readonly markers: readonly Marker[]; readonly targetUs: bigint }
  | { readonly mode: "timer"; readonly intervalMs: number; readonly timeoutMs: number };

class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

function wholeIn(values: ReadonlyMap<string, string>, flag: string, fallback: number, min: number, max: number): number {
  const text = values.get(flag);
  if (text === undefined) return fallback;
  const value = WHOLE.test(text) ? Number(text) : Number.NaN;
  if (!(value >= min && value <= max)) throw new UsageError(`${flag} must be a whole number from ${min} to ${max}`);
  return value;
}

/** The validated command; every error names a flag or a rule, never a value. */
function planOf(argv: readonly string[]): Plan {
  // Before anything else, so no later message can quote one.
  for (const arg of argv) {
    const name = arg.startsWith("--") ? arg.split("=", 1)[0]!.toLowerCase() : "";
    if (name.includes("url") || URL_SHAPED.test(arg)) {
      throw new UsageError(
        "a URL or connection string was passed as an argument (not echoed); it comes only from the hidden prompt",
      );
    }
  }
  const mode = argv[0];
  if (mode !== "writer" && mode !== "reader" && mode !== "timer") throw new UsageError(USAGE);
  const allowed: readonly string[] = FLAGS[mode];
  const values = new Map<string, string>();
  for (let at = 1; at < argv.length; at += 2) {
    const flag = argv[at]!;
    const value = argv[at + 1];
    if (!allowed.includes(flag)) throw new UsageError("unknown flag or argument (not echoed)");
    if (values.has(flag)) throw new UsageError(`${flag} given twice`);
    if (value === undefined || value === "" || value.startsWith("--")) throw new UsageError(`${flag} needs a value`);
    values.set(flag, value);
  }

  if (mode === "writer") {
    return {
      mode,
      count: wholeIn(values, "--count", 20, 1, MAX_MARKERS),
      gapMs: wholeIn(values, "--gap-ms", 0, 0, 3_600_000),
    };
  }
  if (mode === "timer") {
    return {
      mode,
      intervalMs: wholeIn(values, "--interval-ms", 1_000, 100, 60_000),
      timeoutMs: wholeIn(values, "--timeout-ms", 3_600_000, 1, 21_600_000),
    };
  }
  const path = values.get("--markers");
  const target = values.get("--target");
  if (path === undefined) throw new UsageError("--markers is required");
  if (target === undefined) throw new UsageError("--target is required");
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new UsageError("--markers cannot be read");
  }
  let markers: Marker[];
  try {
    markers = parseMarkers(text);
  } catch (error) {
    if (!(error instanceof SpikeError)) throw error;
    throw new UsageError(`--markers: ${error.code}`);
  }
  const targetUs = parseTarget(target);
  if (targetUs === null) {
    throw new UsageError("--target is not an ISO 8601 UTC time YYYY-MM-DDTHH:MM:SS[.ffffff]Z (not echoed)");
  }
  return { mode, markers, targetUs };
}

async function run(plan: Plan, url: string, deps: SpikeDeps): Promise<number> {
  if (plan.mode === "timer") {
    const result = await timeUntilReady(
      { connect: () => deps.connect(url, { readOnly: true }), nowMs: deps.nowMs, sleep: deps.sleep },
      { intervalMs: plan.intervalMs, timeoutMs: plan.timeoutMs },
    );
    deps.stdout(JSON.stringify({ schema: TIMER_SCHEMA, ...result, interval_ms: plan.intervalMs, timeout_ms: plan.timeoutMs }));
    return result.ready ? SPIKE_EXIT.OK : SPIKE_EXIT.FAILED;
  }

  const session = await deps.connect(url, { readOnly: plan.mode === "reader" });
  try {
    if (plan.mode === "reader") {
      const restored = await readRestored(session);
      deps.stdout(JSON.stringify(judgeRestore(plan.markers, plan.targetUs, restored)));
      return SPIKE_EXIT.OK;
    }
    const { rows } = await session.query<{ v: unknown }>("SELECT current_setting('server_version_num') AS v");
    const markers = await writeMarkers(session, { count: plan.count, gapMs: plan.gapMs, sleep: deps.sleep });
    deps.stdout(markersText(markers, { gapMs: plan.gapMs, serverVersionNum: String(rows[0]?.v ?? "") }));
    deps.stderr(`spike-pitr: writer committed ${markers.length} markers`);
    return SPIKE_EXIT.OK;
  } finally {
    await session.end().catch(() => {});
  }
}

/** The error's name only; a message could quote its input. */
function nameOf(error: unknown): string {
  return error instanceof Error && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(error.name) ? error.name : "non-Error";
}

/** Runs one spike command and returns its exit code. */
export async function spikeMain(argv: readonly string[], deps: SpikeDeps): Promise<number> {
  let plan: Plan;
  try {
    plan = planOf(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    deps.stderr(`spike-pitr: ${error.message}`);
    return SPIKE_EXIT.USAGE;
  }

  let url: string;
  try {
    const secret = await deps.readSecret(PROMPT_LABEL);
    url = verifiedPgUrlFromEnv(
      { [URL_NAME]: secret, NODE_TLS_REJECT_UNAUTHORIZED: deps.env.NODE_TLS_REJECT_UNAUTHORIZED },
      URL_NAME,
    );
  } catch (error) {
    if (error instanceof PgUrlError) deps.stderr(`spike-pitr: ${error.message}`);
    else if (error instanceof SpikeError) deps.stderr(`spike-pitr: ${error.code}`);
    else deps.stderr(`spike-pitr: prompt failed: ${nameOf(error)}`);
    return SPIKE_EXIT.USAGE;
  }

  try {
    return await run(plan, url, deps);
  } catch (error) {
    if (error instanceof SqlError || error instanceof SpikeError) {
      deps.stderr(`spike-pitr: failed: ${error.message}`);
    } else {
      deps.stderr(`spike-pitr: crash: ${nameOf(error)}`);
    }
    return SPIKE_EXIT.FAILED;
  }
}

if (import.meta.main) {
  process.exitCode = await spikeMain(process.argv.slice(2), {
    env: process.env,
    stdout: (line) => process.stdout.write(`${line}\n`),
    stderr: (line) => process.stderr.write(`${line}\n`),
    readSecret: (label) => promptHidden(label, process.stdin, process.stderr),
    connect: (url, { readOnly }) => connectPg(url, { readOnly, applicationName: APPLICATION_NAME }),
    nowMs: () => Math.round(performance.now()),
    sleep: (ms) => delay(ms).then(() => undefined),
  });
}
