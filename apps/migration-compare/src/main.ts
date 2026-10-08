// The migration-compare CLI (#3017): one night of the exact compare.
//
//   migration-compare night --archive <file.gz> --archive-key <key>
//     --sha256-file <file> --manifest <file> --signature <file> --out <file>
//     --provider local --snapshot <id> --database <name>
//     [--register <file> [--register-status signed|any]]
//     [--evidence-out <file.json> --environment preview|production]
//
// --database names the one database the bridge mirrors: the only database
// compared, and the one every canary must live in. --register applies the
// disposition register the bridge applies to the truth before the compare
// (src/disposition.ts); without it the truth is the archive as dumped.
// --evidence-out also writes the night's D4 exit evidence (d4-compare-night/v1,
// src/evidence.ts) after a recorded verdict, never after a WAIT or REFUSED
// night, with the run id from COMPARE_RUN_ID.
//
// Connection strings and secrets come only from the environment, read by
// name and never printed: COMPARE_PG_URL, COMPARE_CANARY_PUBLIC_KEY_FILE,
// COMPARE_HMAC_KEY_FILE, COMPARE_DEADMAN_URL, COMPARE_FALLBACK_RECHECK,
// COMPARE_FALLBACK_LEDGER_ENTRY, COMPARE_RUN_ID and, with --provider
// planetscale, COMPARE_PLANETSCALE_*. COMPARE_PG_URL must set
// sslmode=verify-full (G3, #3024); any other URL is refused with exit 2
// before any connection, without echo (src/sql/pg-url.ts). A --*url* flag or
// any URL-shaped argument is refused without echo. An enabled fallback flag
// is refused because the production recheck is not built. Output is
// value-free: the outcome JSON (names, counts, seq numbers), error codes and
// error names.
//
// The canary manifest's tooling (K10, src/canary/plan.ts and sign.ts), none of
// which connects to anything:
//
//   migration-compare canary plan --night <YYYY-MM-DD> --database <name>
//     --seed <hex> --out <plan.json> [--count <n>]
//     [--archive-key <key> --manifest-out <manifest.json>]
//   migration-compare canary sign --manifest <file> --signature-out <file>
//   migration-compare canary verify --manifest <file> --signature <file>
//     --archive-key <key> --database <name>
//   migration-compare canary revert --night <YYYY-MM-DD> --database <name>
//     --seed <hex> --out <revert.json> [--count <n>]
//
// sign reads the Ed25519 private key from the file that
// COMPARE_CANARY_SIGNING_KEY_FILE names (regular, mode 0600, no link), and
// verify the public key from COMPARE_CANARY_PUBLIC_KEY_FILE, as the night
// does. Neither key, nor its path, is ever printed. revert re-derives the
// same ids as plan and writes them; it never connects.

import { randomBytes } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { open, rename, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { archiveMeta } from "../../../packages/data-model/bin/archive-meta.ts";
import {
  ManifestError,
  ed25519Verifier,
  loadCanaryManifest,
  nightOfArchiveKey,
  type ManifestVerifier,
} from "./canary/manifest.ts";
import { CanaryPlanError, planCanaries, seedOfHex } from "./canary/plan.ts";
import { revertCanaries } from "./canary/revert.ts";
import {
  CanarySignError,
  checkBeforeSigning,
  readSigningKey,
  signatureFileOf,
} from "./canary/sign.ts";
import { isUserDatabase } from "./compare/database.ts";
import { runCompare } from "./compare/run-compare.ts";
import { sqlTargetReader } from "./compare/target.ts";
import { loadD1Schemas, sqlTypedRowsReader, type D1Schemas } from "./compare/typed-reader.ts";
import { pingDeadman } from "./deadman.ts";
import {
  DispositionInputError,
  loadDisposition,
  type Disposition,
} from "./disposition.ts";
import {
  compareNightEvidence,
  EVIDENCE_SCHEMA,
  isCalendarDate,
  isEvidenceEnvironment,
  isRunId,
  type EvidenceEnvironment,
} from "./evidence.ts";
import { FallbackError, fallbackAuthorityFromEnv } from "./fallback.ts";
import { runNight, type NightDeps, type NightOutcome } from "./night.ts";
import { readHistoryWindow } from "./point/history.ts";
import { localSnapshotProvider } from "./point/local-snapshot.ts";
import {
  PlanetScaleApiError,
  planetScaleApiConfigFromEnv,
  planetScaleBranchApi,
} from "./point/planetscale-api.ts";
import { planetScalePitrProvider } from "./point/planetscale.ts";
import type { ComparePointProvider } from "./point/provider.ts";
import { connectPg } from "./sql/pg.ts";
import { PgUrlError, verifiedPgUrlFromEnv } from "./sql/pg-url.ts";
import type { PgConnection } from "./sql/session.ts";

export const EXIT = {
  COUNTING: 0,
  FAIL: 1,
  USAGE: 2,
  VOID: 3,
  REFUSED: 4,
  CRASH: 70,
  WAIT: 75,
} as const;

const OUTCOME_SCHEMA = "migration-compare-night/v1";

/** One lowercase sha256, optionally followed by a file name (sha256sum). */
const SHA256_FILE = /^([0-9a-f]{64})(?:[ \t][^\n]*)?\n?$/;
const URL_SHAPED = /[a-z][a-z0-9+.-]*:\/\//i;
const PRINTABLE_CODE = /^[A-Za-z0-9_-]{1,64}$/;

const FLAGS = [
  "--archive",
  "--archive-key",
  "--sha256-file",
  "--manifest",
  "--signature",
  "--out",
  "--provider",
  "--snapshot",
  "--database",
  "--register",
  "--register-status",
  "--evidence-out",
  "--environment",
] as const;
type Flag = (typeof FLAGS)[number];
/** Optional flags; --snapshot is checked against the provider in main. */
const OPTIONAL_FLAGS: ReadonlySet<Flag> = new Set([
  "--snapshot",
  "--register",
  "--register-status",
  "--evidence-out",
  "--environment",
]);

interface Io {
  stdout(line: string): void;
  stderr(line: string): void;
}

const processIo: Io = {
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
};

class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

const USAGE =
  "usage: migration-compare night --archive <file.gz> --archive-key <key> --sha256-file <file> " +
  "--manifest <file> --signature <file> --out <file> --provider local|planetscale " +
  "[--snapshot <id>] --database <name> [--register <file> [--register-status signed|any]] " +
  "[--evidence-out <file.json> --environment preview|production] | " +
  "migration-compare canary plan|sign|verify|revert ...";

const CANARY_USAGE =
  "usage: migration-compare canary plan --night <YYYY-MM-DD> --database <name> --seed <hex> " +
  "--out <plan.json> [--count <n>] [--archive-key <key> --manifest-out <manifest.json>] | " +
  "canary sign --manifest <file> --signature-out <file> | " +
  "canary verify --manifest <file> --signature <file> --archive-key <key> --database <name> | " +
  "canary revert --night <YYYY-MM-DD> --database <name> --seed <hex> --out <revert.json> [--count <n>]";

/** Each canary command's flags, then which of them are optional. */
const CANARY_COMMANDS = {
  plan: {
    flags: ["--night", "--database", "--seed", "--out", "--count", "--archive-key", "--manifest-out"],
    optional: ["--count", "--archive-key", "--manifest-out"],
  },
  sign: { flags: ["--manifest", "--signature-out"], optional: [] },
  verify: { flags: ["--manifest", "--signature", "--archive-key", "--database"], optional: [] },
  revert: {
    flags: ["--night", "--database", "--seed", "--out", "--count"],
    optional: ["--count"],
  },
} as const satisfies Record<string, { flags: readonly string[]; optional: readonly string[] }>;
/** Canaries planted per night without --count: one of each mode. */
const DEFAULT_CANARY_COUNT = 3;

/**
 * Refuses a --*url* flag or a URL-shaped argument. Run before anything else,
 * so no later message can quote one.
 */
function refuseUrlArguments(argv: readonly string[]): void {
  for (const arg of argv) {
    const name = arg.startsWith("--") ? arg.split("=", 1)[0]!.toLowerCase() : "";
    if (name.includes("url") || URL_SHAPED.test(arg)) {
      throw new UsageError(
        "a URL or connection string was passed as an argument (not echoed); connection strings come only from COMPARE_PG_URL",
      );
    }
  }
}

/** `--flag value` pairs; every error names a flag or a rule, never a value. */
function parseFlagValues<F extends string>(
  args: readonly string[],
  flags: readonly F[],
  optional: ReadonlySet<F>,
): Map<F, string> {
  const values = new Map<F, string>();
  for (let at = 0; at < args.length; at += 2) {
    const flag = args[at]!;
    const value = args[at + 1];
    if (!(flags as readonly string[]).includes(flag)) {
      throw new UsageError("unknown flag or argument (not echoed)");
    }
    if (values.has(flag as F)) throw new UsageError(`${flag} given twice`);
    if (value === undefined || value === "" || value.startsWith("--")) {
      throw new UsageError(`${flag} needs a value`);
    }
    values.set(flag as F, value);
  }
  for (const flag of flags) {
    if (optional.has(flag)) continue;
    if (!values.has(flag)) throw new UsageError(`${flag} is required`);
  }
  return values;
}

/** The night's flag values; every error names a flag or a rule, never a value. */
function parseArgs(argv: readonly string[]): Map<Flag, string> {
  if (argv[0] !== "night") throw new UsageError(USAGE);
  return parseFlagValues(argv.slice(1), FLAGS, OPTIONAL_FLAGS);
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** The error's name and a printable code, never its message. */
export function crashLine(error: unknown): string {
  const name = error instanceof Error ? error.name : "non-Error";
  const code = crashCode(error);
  return code === null ? `crash: ${name}` : `crash: ${name} ${code}`;
}

/**
 * A SQLSTATE, or `error.code` when that is a short token. SqlError stores the
 * SQLSTATE on `sqlState`, not `code`. Messages stay out: a driver message can
 * quote a connection string.
 */
function crashCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const record = error as { code?: unknown; sqlState?: unknown };
  if (typeof record.sqlState === "string" && PRINTABLE_CODE.test(record.sqlState)) return record.sqlState;
  if (typeof record.code === "string" && PRINTABLE_CODE.test(record.code)) return record.code;
  return null;
}

function exitOf(outcome: NightOutcome): number {
  if (outcome.kind === "wait") return EXIT.WAIT;
  if (outcome.kind === "refuse") return EXIT.REFUSED;
  return EXIT[outcome.verdict.kind];
}

function summaryOf(outcome: NightOutcome): string {
  if (outcome.kind === "verdict") {
    const v = outcome.verdict;
    const reasons = v.reasons.length === 0 ? "" : ` reasons=${v.reasons.join(",")}`;
    return `night ${v.kind}${reasons} planned=${v.planned} found=${v.found} missed=${v.missed} unplanned=${v.unplanned} unresolved=${v.unresolved}`;
  }
  return outcome.kind === "wait"
    ? `night WAIT ${outcome.reason}`
    : `night REFUSED ${outcome.reason}`;
}

/**
 * The recorded outcome: one OUTCOME_SCHEMA JSON line. The register's sha256
 * is null when no register was applied.
 */
export function outcomeText(
  fields: {
    readonly night: string;
    readonly archiveKey: string;
    readonly registerSha256: string | null;
  },
  outcome: NightOutcome,
): string {
  return JSON.stringify({
    schema: OUTCOME_SCHEMA,
    night: fields.night,
    archive_key: fields.archiveKey,
    disposition_register_sha256: fields.registerSha256,
    ...outcome,
  });
}

/**
 * The disposition the bridge applies, or null without --register. A
 * --register-status or a COMPARE_HMAC_KEY_FILE without --register is refused,
 * so a half-configured register never silently compares undisposed truth.
 * Returns a usage message on refusal; the key and its path are never in it.
 */
function dispositionOf(
  values: ReadonlyMap<Flag, string>,
  env: Readonly<Record<string, string | undefined>>,
): Disposition | null | { readonly refused: string } {
  const registerFile = values.get("--register");
  const registerStatus = values.get("--register-status");
  const keyFile = env.COMPARE_HMAC_KEY_FILE;
  const keySet = keyFile !== undefined && keyFile !== "";
  if (registerFile === undefined) {
    if (registerStatus !== undefined) return { refused: "--register-status needs --register" };
    if (keySet) return { refused: "COMPARE_HMAC_KEY_FILE is set without --register" };
    return null;
  }
  if (registerStatus !== undefined && registerStatus !== "signed" && registerStatus !== "any") {
    return { refused: "--register-status must be signed or any" };
  }
  try {
    return loadDisposition({
      registerFile,
      registerStatus: registerStatus ?? "signed",
      ...(keySet ? { hmacKeyFile: keyFile } : {}),
    });
  } catch (error) {
    if (!(error instanceof DispositionInputError)) throw error;
    const source = error.code.startsWith("hmac-key-") ? "COMPARE_HMAC_KEY_FILE" : "--register";
    return { refused: `${source}: ${error.message}` };
  }
}

interface EvidenceTarget {
  readonly path: string;
  readonly environment: EvidenceEnvironment;
  readonly runId: string;
}

/**
 * Where the night's exit evidence goes, or null without --evidence-out.
 * Refused, with a message naming a flag, a variable or a rule and never a
 * value, when half configured: --evidence-out and --environment go together,
 * and need a COMPARE_RUN_ID the tracker accepts and a readable --manifest,
 * whose sha256 the evidence records (a night that could not read it could
 * not record its FAIL).
 */
function evidenceTargetOf(
  values: ReadonlyMap<Flag, string>,
  env: Readonly<Record<string, string | undefined>>,
): EvidenceTarget | null | { readonly refused: string } {
  const path = values.get("--evidence-out");
  const environment = values.get("--environment");
  if (path === undefined) {
    return environment === undefined ? null : { refused: "--environment needs --evidence-out" };
  }
  if (environment === undefined) return { refused: "--evidence-out needs --environment" };
  if (!isEvidenceEnvironment(environment)) return { refused: "--environment must be preview or production" };
  if (!path.endsWith(".json")) {
    return { refused: "--evidence-out must name a .json file; the exit tracker reads no other" };
  }
  if (resolve(path) === resolve(values.get("--out")!)) return { refused: "--evidence-out must differ from --out" };
  const runId = env.COMPARE_RUN_ID;
  if (runId === undefined || runId === "") return { refused: "COMPARE_RUN_ID is not set; --evidence-out needs it" };
  if (!isRunId(runId)) return { refused: "COMPARE_RUN_ID is not 1 to 128 of A-Z a-z 0-9 . _ - (not echoed)" };
  if (readText(values.get("--manifest")!) === null) {
    return { refused: "--manifest cannot be read; --evidence-out records its sha256" };
  }
  return { path, environment, runId };
}

/** Writes exactly `bytes` to `path` through a synced temporary file and a rename. */
async function writeBytesDurably(path: string, bytes: Uint8Array | string): Promise<void> {
  const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(bytes);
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

/** Writes `text` and a newline to `path` through a synced temporary file and a rename. */
async function writeDurably(path: string, text: string): Promise<void> {
  await writeBytesDurably(path, `${text}\n`);
}

/**
 * The canary manifest verifier from COMPARE_CANARY_PUBLIC_KEY_FILE, or a
 * usage message naming the variable only. The nightly runner
 * (src/service/config.ts) runs it too, before it fetches the archive.
 */
export function verifierFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): ManifestVerifier | { readonly refused: string } {
  const keyFile = env.COMPARE_CANARY_PUBLIC_KEY_FILE;
  if (keyFile === undefined || keyFile === "") {
    return { refused: "COMPARE_CANARY_PUBLIC_KEY_FILE is not set" };
  }
  const pem = readText(keyFile);
  if (pem === null) return { refused: "COMPARE_CANARY_PUBLIC_KEY_FILE cannot be read" };
  try {
    return ed25519Verifier(pem);
  } catch {
    return { refused: "COMPARE_CANARY_PUBLIC_KEY_FILE is not an Ed25519 public key" };
  }
}

function readBytes(path: string): Uint8Array | null {
  try {
    return new Uint8Array(readFileSync(path));
  } catch {
    return null;
  }
}

/**
 * One canary command (K10): plan, sign, verify or revert. Exit 0 when done, 1 when
 * verify finds the manifest invalid, 2 for a usage or configuration error
 * (nothing written), 70 for a crash. Output names counts, codes, flags and
 * variables, never a path, a seed or key material.
 */
async function canaryMain(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  io: Io,
): Promise<number> {
  const usage = (message: string) => {
    io.stderr(`migration-compare: ${message}`);
    return EXIT.USAGE;
  };
  const command = argv[0];
  if (command !== "plan" && command !== "sign" && command !== "verify" && command !== "revert") {
    return usage(CANARY_USAGE);
  }
  const spec = CANARY_COMMANDS[command];
  let values: Map<string, string>;
  try {
    values = parseFlagValues<string>(argv.slice(1), spec.flags, new Set<string>(spec.optional));
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    return usage(error.message);
  }
  try {
    switch (command) {
      case "plan":
        return await canaryPlan(values, io, usage);
      case "sign":
        return await canarySign(values, env, io, usage);
      case "verify":
        return canaryVerify(values, env, io, usage);
      case "revert":
        return await canaryRevert(values, io, usage);
      default: {
        const _exhaustive: never = command;
        throw new Error(`unhandled canary command: ${String(_exhaustive)}`);
      }
    }
  } catch (error) {
    io.stderr(`migration-compare: ${crashLine(error)}`);
    return EXIT.CRASH;
  }
}

type Usage = (message: string) => number;

async function canaryPlan(values: ReadonlyMap<string, string>, io: Io, usage: Usage): Promise<number> {
  const out = values.get("--out")!;
  const seed = seedOfHex(values.get("--seed")!);
  if (seed === null) return usage("--seed must be 32 to 128 lowercase hex digits (not echoed)");
  const countText = values.get("--count") ?? String(DEFAULT_CANARY_COUNT);
  if (!/^[0-9]{1,7}$/.test(countText)) return usage("--count must be a whole number (not echoed)");
  const archiveKey = values.get("--archive-key");
  const manifestOut = values.get("--manifest-out");
  if ((archiveKey === undefined) !== (manifestOut === undefined)) {
    return usage("--archive-key and --manifest-out go together");
  }
  if (manifestOut !== undefined && resolve(manifestOut) === resolve(out)) {
    return usage("--manifest-out must differ from --out");
  }
  let plan: ReturnType<typeof planCanaries>;
  try {
    plan = planCanaries({
      night: values.get("--night")!,
      database: values.get("--database")!,
      seed,
      count: Number(countText),
      ...(archiveKey === undefined ? {} : { manifest: { archiveKey, createdAtMs: Date.now() } }),
    });
  } catch (error) {
    if (!(error instanceof CanaryPlanError)) throw error;
    return usage(`canary plan refused: ${error.code}`);
  }
  await writeBytesDurably(out, plan.planText);
  if (manifestOut !== undefined && plan.manifestBytes !== null) {
    await writeBytesDurably(manifestOut, plan.manifestBytes);
  }
  io.stderr(
    `migration-compare: canary plan: ${plan.canaries.length} canaries in ${plan.ns}` +
      (plan.manifestBytes === null ? ", no manifest (no --archive-key)" : ", manifest written"),
  );
  return 0;
}

async function canaryRevert(values: ReadonlyMap<string, string>, io: Io, usage: Usage): Promise<number> {
  const out = values.get("--out")!;
  const seed = seedOfHex(values.get("--seed")!);
  if (seed === null) return usage("--seed must be 32 to 128 lowercase hex digits (not echoed)");
  const countText = values.get("--count") ?? String(DEFAULT_CANARY_COUNT);
  if (!/^[0-9]{1,7}$/.test(countText)) return usage("--count must be a whole number (not echoed)");
  let revert: ReturnType<typeof revertCanaries>;
  try {
    revert = revertCanaries({
      night: values.get("--night")!,
      database: values.get("--database")!,
      seed,
      count: Number(countText),
    });
  } catch (error) {
    if (!(error instanceof CanaryPlanError)) throw error;
    return usage(`canary revert refused: ${error.code}`);
  }
  await writeBytesDurably(out, revert.revertText);
  io.stderr(`migration-compare: canary revert: ${revert.ids.length} ids in ${revert.ns}`);
  return 0;
}

async function canarySign(
  values: ReadonlyMap<string, string>,
  env: Readonly<Record<string, string | undefined>>,
  io: Io,
  usage: Usage,
): Promise<number> {
  const keyFile = env.COMPARE_CANARY_SIGNING_KEY_FILE;
  if (keyFile === undefined || keyFile === "") return usage("COMPARE_CANARY_SIGNING_KEY_FILE is not set");
  const manifestPath = values.get("--manifest")!;
  const out = values.get("--signature-out")!;
  if (resolve(out) === resolve(manifestPath)) return usage("--signature-out must differ from --manifest");
  const bytes = readBytes(manifestPath);
  if (bytes === null) return usage("--manifest cannot be read");
  let entries: number;
  try {
    entries = checkBeforeSigning(bytes).entries.length;
  } catch (error) {
    if (!(error instanceof ManifestError)) throw error;
    return usage(`--manifest: manifest-invalid ${error.code}`);
  }
  // The key is read last, so it is in memory only for the signing itself.
  let signature: Uint8Array;
  try {
    signature = signatureFileOf(bytes, readSigningKey(keyFile));
  } catch (error) {
    if (!(error instanceof CanarySignError)) throw error;
    return usage(`COMPARE_CANARY_SIGNING_KEY_FILE: ${error.code}`);
  }
  await writeBytesDurably(out, signature);
  io.stderr(`migration-compare: canary manifest signed: ${entries} entries`);
  return 0;
}

function canaryVerify(
  values: ReadonlyMap<string, string>,
  env: Readonly<Record<string, string | undefined>>,
  io: Io,
  usage: Usage,
): number {
  const archiveKey = values.get("--archive-key")!;
  const night = nightOfArchiveKey(archiveKey);
  if (night === null) return usage("--archive-key is not a nightly archive key (not echoed)");
  const database = values.get("--database")!;
  if (!isUserDatabase(database)) return usage("--database is not a user database name (not echoed)");
  const verifier = verifierFromEnv(env);
  if ("refused" in verifier) return usage(verifier.refused);
  const bytes = readBytes(values.get("--manifest")!);
  if (bytes === null) return usage("--manifest cannot be read");
  const signature = readBytes(values.get("--signature")!);
  if (signature === null) return usage("--signature cannot be read");
  try {
    const manifest = loadCanaryManifest(bytes, signature, verifier, {
      night,
      archiveKey,
      runStartedAtMs: Date.now(),
      database,
    });
    io.stderr(`migration-compare: canary verify PASS: ${manifest.entries.length} entries`);
    return 0;
  } catch (error) {
    if (!(error instanceof ManifestError)) throw error;
    io.stderr(`migration-compare: manifest invalid: ${error.code}`);
    return EXIT.FAIL;
  }
}

/**
 * Runs one CLI command and returns its exit code. `connect` opens every
 * Postgres session the night uses (the history read and the compare point);
 * it defaults to connectPg and is replaced only by tests, which stand
 * Postgres in with PGlite to drive main end to end. `ping`, when given,
 * replaces the COMPARE_DEADMAN_URL ping: the nightly runner
 * (src/service/runner.ts) passes one that only notes the request, and pings
 * after its own record.
 */
export async function main(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  io: Io = processIo,
  {
    connect = connectPg,
    ping,
  }: {
    readonly connect?: (connectionString: string) => Promise<PgConnection>;
    readonly ping?: () => Promise<"PASS" | "FAIL">;
  } = {},
): Promise<number> {
  try {
    refuseUrlArguments(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.stderr(`migration-compare: ${error.message}`);
    return EXIT.USAGE;
  }
  if (argv[0] === "canary") return canaryMain(argv.slice(1), env, io);
  let values: Map<Flag, string>;
  try {
    values = parseArgs(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.stderr(`migration-compare: ${error.message}`);
    return EXIT.USAGE;
  }
  const usage = (message: string) => {
    io.stderr(`migration-compare: ${message}`);
    return EXIT.USAGE;
  };
  const refused = (reason: string, detail: string) => {
    io.stderr(`migration-compare: refused: ${reason} (${detail})`);
    return EXIT.REFUSED;
  };

  const provider = values.get("--provider")!;
  if (provider !== "local" && provider !== "planetscale") {
    return usage("--provider must be local or planetscale");
  }
  if (provider === "local" && !values.has("--snapshot")) {
    return usage("--snapshot is required with --provider local");
  }
  if (provider === "planetscale" && values.has("--snapshot")) {
    return usage("--snapshot is only valid with --provider local");
  }
  // Refuse a missing PlanetScale token set before any other connection env,
  // so a misconfigured compare service never fetches an archive only to fail.
  let planetScaleConfig: ReturnType<typeof planetScaleApiConfigFromEnv> | null = null;
  if (provider === "planetscale") {
    try {
      planetScaleConfig = planetScaleApiConfigFromEnv(env);
    } catch (error) {
      if (error instanceof PlanetScaleApiError) {
        return usage(`COMPARE_PLANETSCALE_*: ${error.code}`);
      }
      throw error;
    }
  }

  const database = values.get("--database")!;
  if (!isUserDatabase(database)) {
    return usage("--database is not a user database name (not echoed)");
  }

  const archiveKey = values.get("--archive-key")!;
  const night = nightOfArchiveKey(archiveKey);
  if (night === null) return usage("--archive-key is not a nightly archive key (not echoed)");

  try {
    if (fallbackAuthorityFromEnv(env).enabled) {
      return refused(
        "fallback-not-built",
        "the plan section 7.4 production recheck is not built; it needs a Gate-2 read",
      );
    }
  } catch (error) {
    if (!(error instanceof FallbackError)) throw error;
    return usage(`COMPARE_FALLBACK_RECHECK: ${error.code}`);
  }

  // Before the canary key and any connection: a URL that does not verify the
  // server certificate and host name never reaches the driver.
  let pgUrl: string;
  try {
    pgUrl = verifiedPgUrlFromEnv(env, "COMPARE_PG_URL");
  } catch (error) {
    if (!(error instanceof PgUrlError)) throw error;
    return usage(error.message);
  }

  const canaryVerifier = verifierFromEnv(env);
  if ("refused" in canaryVerifier) return usage(canaryVerifier.refused);
  const verifier: ManifestVerifier = canaryVerifier;

  const deadmanUrl = env.COMPARE_DEADMAN_URL;
  if (deadmanUrl !== undefined && deadmanUrl !== "") {
    let https = false;
    try {
      https = new URL(deadmanUrl).protocol === "https:";
    } catch {
      https = false;
    }
    if (!https) return usage("COMPARE_DEADMAN_URL must be an https URL (not echoed)");
  }

  // Before any connection, like every other input.
  const disposition = dispositionOf(values, env);
  if (disposition !== null && "refused" in disposition) return usage(disposition.refused);
  const evidenceConfig = evidenceTargetOf(values, env);
  if (evidenceConfig !== null && "refused" in evidenceConfig) return usage(evidenceConfig.refused);
  const evidence: EvidenceTarget | null = evidenceConfig;
  if (evidence !== null && !isCalendarDate(night)) {
    return usage("--archive-key does not stamp a real calendar date, which --evidence-out records (not echoed)");
  }

  const shaText = readText(values.get("--sha256-file")!);
  const sha = shaText === null ? null : SHA256_FILE.exec(shaText);
  if (sha === null) return usage("--sha256-file does not hold one lowercase sha256");
  const expectedSha = sha[1]!;

  // Where each contracted namespace's D1 tables live, so the compare checks
  // it typed (K12). Resolved before any connection: a contract or domain the
  // repository cannot place is a broken build, not a night.
  let d1: D1Schemas;
  try {
    d1 = loadD1Schemas();
  } catch (error) {
    io.stderr(`migration-compare: ${crashLine(error)}`);
    return EXIT.CRASH;
  }

  let pointProvider: ComparePointProvider;
  if (provider === "local") {
    try {
      pointProvider = localSnapshotProvider({
        connect: () => connect(pgUrl),
        snapshotId: values.get("--snapshot")!,
      });
    } catch {
      return usage("--snapshot is not a snapshot id (not echoed)");
    }
  } else {
    pointProvider = planetScalePitrProvider(planetScaleBranchApi(planetScaleConfig!));
  }

  const archivePath = values.get("--archive")!;
  const manifestPath = values.get("--manifest")!;
  const signaturePath = values.get("--signature")!;
  const outPath = values.get("--out")!;
  /** The manifest bytes the night verified, for the evidence's sha256. */
  let manifestBytes: Uint8Array | null = null;

  const deps: NightDeps = {
    archive: () => createReadStream(archivePath),
    async archiveMeta() {
      const meta = await archiveMeta(createReadStream(archivePath));
      return { sha256: meta.sha256, t0: meta.oplog.last_ts };
    },
    expectedSha256: async () => expectedSha,
    async history(t0Key) {
      const session = await connect(pgUrl);
      try {
        return await readHistoryWindow(session, t0Key);
      } finally {
        await session.end().catch(() => {});
      }
    },
    provider: pointProvider,
    manifest(runStartedAtMs) {
      try {
        manifestBytes = readFileSync(manifestPath);
        return loadCanaryManifest(
          manifestBytes,
          readFileSync(signaturePath),
          verifier,
          { night, archiveKey, runStartedAtMs, database },
        );
      } catch (error) {
        io.stderr(
          `migration-compare: manifest invalid: ${error instanceof ManifestError ? error.code : "unreadable"}`,
        );
        return null;
      }
    },
    compare: (archive, session, t0) =>
      runCompare(archive, sqlTargetReader(session), {
        t0,
        database,
        typed: sqlTypedRowsReader(session, d1),
        ...(disposition === null ? {} : { dispose: disposition.dispose }),
      }),
    async record(outcome) {
      const text = outcomeText(
        { night, archiveKey, registerSha256: disposition?.registerSha256 ?? null },
        outcome,
      );
      // Built before anything is written, so evidence the tracker would
      // refuse records nothing. A failed evidence write throws after the
      // outcome is recorded: the night crashes and the dead-man is not pinged.
      const nightEvidence =
        evidence === null || outcome.kind !== "verdict"
          ? null
          : compareNightEvidence({
              environment: evidence.environment,
              night,
              runId: evidence.runId,
              manifestBytes,
              verdict: outcome.verdict,
              report: outcome.report,
            });
      await writeDurably(outPath, text);
      io.stdout(text);
      if (evidence !== null && nightEvidence !== null) {
        await writeDurably(evidence.path, JSON.stringify(nightEvidence));
        io.stderr(`migration-compare: evidence ${EVIDENCE_SCHEMA} ${nightEvidence.verdict} written`);
      }
    },
    async ping() {
      if (ping !== undefined) return ping();
      if (deadmanUrl === undefined || deadmanUrl === "") {
        io.stderr("migration-compare: deadman not configured");
        return "FAIL";
      }
      const result = await pingDeadman(deadmanUrl);
      io.stderr(`migration-compare: deadman ${result}`);
      return result;
    },
    nowUs: () => BigInt(Date.now()) * 1000n,
  };

  try {
    const outcome = await runNight(deps);
    io.stderr(`migration-compare: ${summaryOf(outcome)}`);
    return exitOf(outcome);
  } catch (error) {
    io.stderr(`migration-compare: ${crashLine(error)}`);
    return EXIT.CRASH;
  }
}
