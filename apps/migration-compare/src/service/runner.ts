// The compare service's nightly runner (#3017 K9): what the image runs
// (bin/migration-compare-nightly.ts). The CLI night needs local files; this
// produces them and runs the night in process:
//
//   1. refuse any argument and any unusable configuration before anything is
//      fetched: its own variables, and main's with main's own rules
//      (src/service/config.ts) (exit 2; an enabled fallback exits 4).
//      COMPARE_PROVIDER is local (with COMPARE_SNAPSHOT) or planetscale
//      (K16, COMPARE_PLANETSCALE_*). A set COMPARE_REGISTER_FILE is passed as
//      --register after the same loadDisposition checks main uses;
//   2. list one night's prefix of the backup bucket, read-only, and pick the
//      newest `mongo/<label>-<night>T<HHMMSS>Z.archive.gz` (none: exit 4,
//      no-archive);
//   3. fetch the archive, its .sha256 sidecar, and the night's manifest and
//      signature (`<prefix><night>.manifest.json` and `.manifest.sig`) into a
//      private work directory;
//   4. run main's night on them, always with the D4 exit evidence (K7);
//   5. on WAIT (exit 75) sleep for the outcome's retry hint (60 s without
//      one, at most 15 minutes, at least 1 s) and run it again on the same
//      files, until the next sleep would end past the deadline: then exit 75
//      without pinging, so the dead-man pages;
//   6. write the evidence file (with COMPARE_EVIDENCE_DIR) and the record (one
//      migration-compare-nightly/v1 JSON line on stdout), and only then, when
//      main asked for a ping (a COUNTING or FAIL verdict), ping the dead-man;
//   7. remove the work directory, archive included, on every path.
//
// The night is the UTC date of the run's start unless COMPARE_NIGHT names
// one. main never sees the dead-man URL or the store's credentials; it pings
// through the seam main exposes, which only notes the request. Output is
// value-free: variable names, codes, counts, keys and main's own outcome.

import { mkdtemp, open, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { pingDeadman } from "../deadman.ts";
import { crashLine, EXIT, main } from "../main.ts";
import type { PgConnection } from "../sql/session.ts";
import { ConfigError, runnerConfigFromEnv, type RunnerConfig } from "./config.ts";
import { R2Error, type ObjectStore } from "./r2.ts";

type Env = Readonly<Record<string, string | undefined>>;

const RECORD_SCHEMA = "migration-compare-nightly/v1";
const OUTCOME_SCHEMA = "migration-compare-night/v1";

/** BRIDGE_BEHIND carries no hint: retry after a minute. */
const DEFAULT_RETRY_MS = 60_000;
const MAX_SLEEP_MS = 900_000;
const MIN_SLEEP_MS = 1_000;

/** Read by the runner only; main's environment never holds them. */
const RUNNER_ONLY: ReadonlySet<string> = new Set([
  "COMPARE_DEADMAN_URL",
  "COMPARE_R2_ACCOUNT_ID",
  "COMPARE_R2_BUCKET",
  "COMPARE_R2_ACCESS_KEY_ID",
  "COMPARE_R2_SECRET_ACCESS_KEY",
]);

/**
 * main's environment: the runner's without the dead-man URL and the store's
 * credentials (RUNNER_ONLY), and with COMPARE_RUN_ID set, from the
 * configuration or derived per run. `env` itself is not changed.
 */
export function mainEnvOf(env: Env, config: RunnerConfig, night: string, startMs: number): Record<string, string | undefined> {
  const mainEnv: Record<string, string | undefined> = Object.fromEntries(
    Object.entries(env).filter(([name]) => !RUNNER_ONLY.has(name)),
  );
  mainEnv.COMPARE_RUN_ID = config.runId ?? `nightly-${config.environment}-${night}-${startMs}`;
  return mainEnv;
}

interface Io {
  stdout(line: string): void;
  stderr(line: string): void;
}

const processIo: Io = {
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
};

export interface Clock {
  nowMs(): number;
  sleep(ms: number): Promise<void>;
}

export interface NightlyDeps {
  /** Builds the store from the environment; a ConfigError refuses the run (exit 2). */
  readonly store: (env: Env) => ObjectStore;
  readonly clock: Clock;
  /** The dead-man ping; pingDeadman by default. */
  readonly ping?: (url: string) => Promise<"PASS" | "FAIL">;
  /** main's connect; connectPg by default. Tests stand Postgres in with PGlite. */
  readonly connect?: (connectionString: string) => Promise<PgConnection>;
  /** The parent of the run's private work directory; the system temp dir by default. */
  readonly workRoot?: string;
  readonly io?: Io;
}

/** How long to sleep after a WAIT whose retry hint is `hint` milliseconds. */
export function retrySleepMs(hint: number | null): number {
  if (hint === null || !Number.isFinite(hint)) return DEFAULT_RETRY_MS;
  return Math.min(MAX_SLEEP_MS, Math.max(MIN_SLEEP_MS, Math.ceil(hint)));
}

/** The newest `mongo/<label>-<night>T<HHMMSS>Z.archive.gz` among `keys`, or null. */
function newestArchiveKey(keys: readonly string[], label: string, night: string): string | null {
  // label and night are validated (src/service/config.ts): letters, digits
  // and dashes only, so neither carries a pattern character.
  const exact = new RegExp(`^mongo/${label}-${night}T\\d{6}Z\\.archive\\.gz$`);
  let newest: string | null = null;
  for (const key of keys) {
    if (exact.test(key) && (newest === null || key > newest)) newest = key;
  }
  return newest;
}

interface NightResult {
  readonly exit: number;
  readonly reason: string | null;
  readonly archiveKey: string | null;
  readonly attempts: number;
  readonly outcome: Record<string, unknown> | null;
  readonly evidence: Record<string, unknown> | null;
  /** main asked for the dead-man ping: a recorded COUNTING or FAIL. */
  readonly pingRequested: boolean;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** main's outcome: the last stdout line, when it is a migration-compare-night/v1 object. */
function outcomeOf(lines: readonly string[]): Record<string, unknown> | null {
  const last = lines.at(-1);
  if (last === undefined) return null;
  try {
    const value: unknown = JSON.parse(last);
    return isObject(value) && value.schema === OUTCOME_SCHEMA ? value : null;
  } catch {
    return null;
  }
}

async function readJsonObject(path: string): Promise<Record<string, unknown> | null> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    return null;
  }
  const value: unknown = JSON.parse(text);
  return isObject(value) ? value : null;
}

/** Writes `text` and a newline to `path` through a synced temporary file and a rename. */
async function writeDurably(path: string, text: string): Promise<void> {
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(`${text}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/**
 * One nightly run; returns the exit code: main's for a night it judged (0
 * COUNTING, 1 FAIL, 3 VOID, 4 REFUSED, 70 crash, 75 WAIT past the deadline),
 * 2 for a usage or configuration refusal, 4 for fallback-not-built or no
 * archive, 70 for a store failure, a failed evidence write, or a crash of the
 * runner itself (which records nothing).
 */
export async function runNightly(argv: readonly string[], env: Env, deps: NightlyDeps): Promise<number> {
  const io = deps.io ?? processIo;
  const say = (line: string) => io.stderr(`migration-compare-nightly: ${line}`);
  if (argv.length > 0) {
    say("takes no arguments (not echoed); its configuration comes from the environment");
    return EXIT.USAGE;
  }
  let config: RunnerConfig;
  let store: ObjectStore;
  try {
    config = runnerConfigFromEnv(env);
    store = deps.store(env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    say(error.message);
    return error.refused ? EXIT.REFUSED : EXIT.USAGE;
  }

  const startMs = deps.clock.nowMs();
  const night = config.night ?? new Date(startMs).toISOString().slice(0, 10);
  let work: string | null = null;
  try {
    // Inside the try: a temp directory that cannot be made (full, or not
    // writable) is a crash like any other, exit 70 with only its code.
    work = await mkdtemp(join(deps.workRoot ?? tmpdir(), "migration-compare-"));
    const result = await judgeNight({ config, store, env, deps, io, say, night, startMs, work });
    return await finish(result, { config, deps, io, say, night });
  } catch (error) {
    say(crashLine(error));
    return EXIT.CRASH;
  } finally {
    // The archive, its sidecar, the manifest and main's files: gone on every
    // path this process controls. A container that is killed outright loses
    // its writable layer with it.
    if (work !== null) await rm(work, { recursive: true, force: true });
  }
}

interface JudgeInput {
  readonly config: RunnerConfig;
  readonly store: ObjectStore;
  readonly env: Env;
  readonly deps: NightlyDeps;
  readonly io: Io;
  readonly say: (line: string) => void;
  readonly night: string;
  readonly startMs: number;
  readonly work: string;
}

async function judgeNight(input: JudgeInput): Promise<NightResult> {
  const { config, store, env, deps, io, say, night, startMs, work } = input;
  const none = { archiveKey: null, attempts: 0, outcome: null, evidence: null, pingRequested: false };
  let keys: readonly string[];
  try {
    keys = await store.list(`mongo/${config.archiveLabel}-${night}T`);
  } catch (error) {
    if (!(error instanceof R2Error)) throw error;
    say(`crash: listing the night's archives failed: ${error.message}`);
    return { ...none, exit: EXIT.CRASH, reason: error.code };
  }
  const archiveKey = newestArchiveKey(keys, config.archiveLabel, night);
  if (archiveKey === null) {
    say(`refused: no-archive (no mongo/<label>-${night}T<HHMMSS>Z.archive.gz in the store)`);
    return { ...none, exit: EXIT.REFUSED, reason: "no-archive" };
  }
  say(`night ${night}: ${archiveKey}`);

  const paths = {
    archive: join(work, "archive.gz"),
    sha256: join(work, "archive.gz.sha256"),
    manifest: join(work, "manifest.json"),
    signature: join(work, "manifest.sig"),
    out: join(work, "outcome.json"),
    evidence: join(work, "evidence.json"),
  };
  for (const [name, key, path] of [
    ["archive", archiveKey, paths.archive],
    ["sidecar", `${archiveKey}.sha256`, paths.sha256],
    ["manifest", `${config.manifestPrefix}${night}.manifest.json`, paths.manifest],
    ["signature", `${config.manifestPrefix}${night}.manifest.sig`, paths.signature],
  ] as const) {
    try {
      await store.fetch(key, path);
    } catch (error) {
      if (!(error instanceof R2Error)) throw error;
      say(`crash: fetching the ${name} failed: ${error.message}`);
      return { ...none, archiveKey, exit: EXIT.CRASH, reason: error.code };
    }
  }

  const mainEnv = mainEnvOf(env, config, night, startMs);
  const argv = [
    "night",
    "--archive",
    paths.archive,
    "--archive-key",
    archiveKey,
    "--sha256-file",
    paths.sha256,
    "--manifest",
    paths.manifest,
    "--signature",
    paths.signature,
    "--out",
    paths.out,
    "--provider",
    config.provider,
    ...(config.provider === "local" && config.snapshot !== null
      ? ["--snapshot", config.snapshot]
      : []),
    "--database",
    config.database,
    "--evidence-out",
    paths.evidence,
    "--environment",
    config.environment,
    ...(config.registerFile === null
      ? []
      : ["--register", config.registerFile, "--register-status", config.registerStatus ?? "signed"]),
  ];

  const deadlineMs = startMs + config.waitDeadlineMs;
  for (let attempts = 1; ; attempts += 1) {
    await rm(paths.evidence, { force: true });
    const stdout: string[] = [];
    let pingRequested = false;
    const exit = await main(
      argv,
      mainEnv,
      { stdout: (line) => stdout.push(line), stderr: (line) => io.stderr(line) },
      {
        connect: deps.connect,
        ping: async () => {
          pingRequested = true;
          return "PASS";
        },
      },
    );
    const outcome = outcomeOf(stdout);
    if (exit === EXIT.WAIT) {
      const hint = outcome?.kind === "wait" && typeof outcome.retryAfterMs === "number" ? outcome.retryAfterMs : null;
      const sleepMs = retrySleepMs(hint);
      if (deps.clock.nowMs() + sleepMs > deadlineMs) {
        say(`wait-deadline: attempt ${attempts} waited and the next retry would end past the deadline; not pinging`);
        return { exit, reason: "wait-deadline", archiveKey, attempts, outcome, evidence: null, pingRequested: false };
      }
      say(`attempt ${attempts} waited; retrying in ${Math.ceil(sleepMs / 1000)} s`);
      await deps.clock.sleep(sleepMs);
      continue;
    }
    const evidence = await readJsonObject(paths.evidence);
    return { exit, reason: null, archiveKey, attempts, outcome, evidence, pingRequested };
  }
}

/**
 * Writes the evidence file (with COMPARE_EVIDENCE_DIR), then the record, then
 * pings when main asked for it. A failed evidence write is a crash: recorded
 * as such, never pinged.
 */
async function finish(
  result: NightResult,
  context: {
    readonly config: RunnerConfig;
    readonly deps: NightlyDeps;
    readonly io: Io;
    readonly say: (line: string) => void;
    readonly night: string;
  },
): Promise<number> {
  const { config, deps, io, say, night } = context;
  let { exit, reason, pingRequested } = result;
  if (result.evidence !== null && config.evidenceDir !== null) {
    // The name the README asks for: one file per environment and night, so a
    // rerun replaces it (the tracker ends a streak on two files for a night).
    const name = `compare-night-${config.environment}-${night}.json`;
    try {
      await writeDurably(join(config.evidenceDir, name), JSON.stringify(result.evidence));
      say(`evidence written to COMPARE_EVIDENCE_DIR as ${name}`);
    } catch (error) {
      say(`crash: writing the evidence to COMPARE_EVIDENCE_DIR failed (${crashLine(error)})`);
      exit = EXIT.CRASH;
      reason = "evidence-write-failed";
      pingRequested = false;
    }
  }
  io.stdout(
    JSON.stringify({
      schema: RECORD_SCHEMA,
      environment: config.environment,
      night,
      archive_key: result.archiveKey,
      attempts: result.attempts,
      exit,
      reason,
      outcome: result.outcome,
      evidence: result.evidence,
    }),
  );
  if (pingRequested) {
    if (config.deadmanUrl === null) {
      say("deadman not configured");
    } else {
      say(`deadman ${await (deps.ping ?? pingDeadman)(config.deadmanUrl)}`);
    }
  }
  return exit;
}
