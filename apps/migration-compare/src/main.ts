// The migration-compare CLI (#3017): one night of the exact compare.
//
//   migration-compare night --archive <file.gz> --archive-key <key>
//     --sha256-file <file> --manifest <file> --signature <file> --out <file>
//     --provider local --snapshot <id> --database <name>
//     [--register <file> [--register-status signed|any]]
//
// --database names the one database the bridge mirrors: the only database
// compared, and the one every canary must live in. --register applies the
// disposition register the bridge applies to the truth before the compare
// (src/disposition.ts); without it the truth is the archive as dumped.
//
// Connection strings and secrets come only from the environment, read by
// name and never printed: COMPARE_PG_URL, COMPARE_CANARY_PUBLIC_KEY_FILE,
// COMPARE_HMAC_KEY_FILE, COMPARE_DEADMAN_URL, COMPARE_FALLBACK_RECHECK and
// COMPARE_FALLBACK_LEDGER_ENTRY. COMPARE_PG_URL must set sslmode=verify-full
// (G3, #3024); any other URL is refused with exit 2 before any connection,
// without echo (src/sql/pg-url.ts). A --*url* flag or any URL-shaped argument
// is refused without echo. `--provider planetscale` is refused because every
// PlanetScale capability is UNVERIFIED (S4, S5, G3, decision 11), and an
// enabled fallback flag is refused because the production recheck is not
// built. Output is value-free: the outcome JSON (names, counts, seq numbers),
// error codes and error names.

import { randomBytes } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { open, rename, rm } from "node:fs/promises";

import { archiveMeta } from "../../../packages/data-model/bin/archive-meta.ts";
import {
  ManifestError,
  ed25519Verifier,
  loadCanaryManifest,
  nightOfArchiveKey,
  type ManifestVerifier,
} from "./canary/manifest.ts";
import { isUserDatabase } from "./compare/database.ts";
import { runCompare } from "./compare/run-compare.ts";
import { sqlTargetReader } from "./compare/target.ts";
import { pingDeadman } from "./deadman.ts";
import {
  DispositionInputError,
  loadDisposition,
  type Disposition,
} from "./disposition.ts";
import { FallbackError, fallbackAuthorityFromEnv } from "./fallback.ts";
import { runNight, type NightDeps, type NightOutcome } from "./night.ts";
import { readHistoryWindow } from "./point/history.ts";
import { localSnapshotProvider } from "./point/local-snapshot.ts";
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
] as const;
type Flag = (typeof FLAGS)[number];
/** Optional flags; --snapshot is checked against the provider in main. */
const OPTIONAL_FLAGS: ReadonlySet<Flag> = new Set([
  "--snapshot",
  "--register",
  "--register-status",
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
  "--manifest <file> --signature <file> --out <file> --provider local --snapshot <id> " +
  "--database <name> [--register <file> [--register-status signed|any]]";

/** The flag values; every error names a flag or a rule, never a value. */
function parseArgs(argv: readonly string[]): Map<Flag, string> {
  // Before anything else, so no later message can quote one.
  for (const arg of argv) {
    const name = arg.startsWith("--") ? arg.split("=", 1)[0]!.toLowerCase() : "";
    if (name.includes("url") || URL_SHAPED.test(arg)) {
      throw new UsageError(
        "a URL or connection string was passed as an argument (not echoed); connection strings come only from COMPARE_PG_URL",
      );
    }
  }
  if (argv[0] !== "night") throw new UsageError(USAGE);
  const values = new Map<Flag, string>();
  for (let at = 1; at < argv.length; at += 2) {
    const flag = argv[at]!;
    const value = argv[at + 1];
    if (!(FLAGS as readonly string[]).includes(flag)) {
      throw new UsageError("unknown flag or argument (not echoed)");
    }
    if (values.has(flag as Flag)) throw new UsageError(`${flag} given twice`);
    if (value === undefined || value === "" || value.startsWith("--")) {
      throw new UsageError(`${flag} needs a value`);
    }
    values.set(flag as Flag, value);
  }
  for (const flag of FLAGS) {
    if (OPTIONAL_FLAGS.has(flag)) continue;
    if (!values.has(flag)) throw new UsageError(`${flag} is required`);
  }
  return values;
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
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && PRINTABLE_CODE.test(code)
    ? `crash: ${name} ${code}`
    : `crash: ${name}`;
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

/** Writes `text` to `path` through a synced temporary file and a rename. */
async function writeDurably(path: string, text: string): Promise<void> {
  const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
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
 * Runs one CLI command and returns its exit code. `connect` opens every
 * Postgres session the night uses (the history read and the compare point);
 * it defaults to connectPg and is replaced only by tests, which stand
 * Postgres in with PGlite to drive main end to end.
 */
export async function main(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  io: Io = processIo,
  { connect = connectPg }: { readonly connect?: (connectionString: string) => Promise<PgConnection> } = {},
): Promise<number> {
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
  if (provider === "planetscale") {
    return refused(
      "provider-unverified",
      "every PlanetScale point-in-time capability is UNVERIFIED until S4, S5, the G3 checklist and decision 11",
    );
  }
  if (provider !== "local") return usage("--provider must be local or planetscale");
  if (!values.has("--snapshot")) return usage("--snapshot is required with --provider local");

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

  const keyFile = env.COMPARE_CANARY_PUBLIC_KEY_FILE;
  if (keyFile === undefined || keyFile === "") {
    return usage("COMPARE_CANARY_PUBLIC_KEY_FILE is not set");
  }
  const pem = readText(keyFile);
  if (pem === null) return usage("COMPARE_CANARY_PUBLIC_KEY_FILE cannot be read");
  let verifier: ManifestVerifier;
  try {
    verifier = ed25519Verifier(pem);
  } catch {
    return usage("COMPARE_CANARY_PUBLIC_KEY_FILE is not an Ed25519 public key");
  }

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

  const shaText = readText(values.get("--sha256-file")!);
  const sha = shaText === null ? null : SHA256_FILE.exec(shaText);
  if (sha === null) return usage("--sha256-file does not hold one lowercase sha256");
  const expectedSha = sha[1]!;

  let pointProvider: ComparePointProvider;
  try {
    pointProvider = localSnapshotProvider({
      connect: () => connect(pgUrl),
      snapshotId: values.get("--snapshot")!,
    });
  } catch {
    return usage("--snapshot is not a snapshot id (not echoed)");
  }

  const archivePath = values.get("--archive")!;
  const manifestPath = values.get("--manifest")!;
  const signaturePath = values.get("--signature")!;
  const outPath = values.get("--out")!;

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
        return loadCanaryManifest(
          readFileSync(manifestPath),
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
        ...(disposition === null ? {} : { dispose: disposition.dispose }),
      }),
    async record(outcome) {
      const text = outcomeText(
        { night, archiveKey, registerSha256: disposition?.registerSha256 ?? null },
        outcome,
      );
      await writeDurably(outPath, text);
      io.stdout(text);
    },
    async ping() {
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
