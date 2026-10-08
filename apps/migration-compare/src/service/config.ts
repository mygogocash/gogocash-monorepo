// The nightly runner's own configuration (#3017 K9), read from the
// environment by name. Every refusal names a variable and a rule, never a
// value. The night's connection string, canary key, HMAC key and fallback
// flags are main's (src/main.ts) and pass through to it untouched, but they
// are checked here first with main's own rules, so a misconfigured service
// refuses before it lists or downloads the archive. The object store's
// credentials are read by src/service/r2.ts.

import { isAbsolute } from "node:path";

import { isUserDatabase } from "../compare/database.ts";
import { DispositionInputError, loadDisposition, type RegisterStatusMode } from "../disposition.ts";
import { isCalendarDate, isEvidenceEnvironment, isRunId, type EvidenceEnvironment } from "../evidence.ts";
import { FallbackError, fallbackAuthorityFromEnv } from "../fallback.ts";
import { verifierFromEnv } from "../main.ts";
import { SNAPSHOT_ID } from "../point/local-snapshot.ts";
import { PlanetScaleApiError, planetScaleApiConfigFromEnv } from "../point/planetscale-api.ts";
import { PgUrlError, verifiedPgUrlFromEnv } from "../sql/pg-url.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** A refusal before anything is fetched: exit 2, or exit 4 for fallback-not-built. */
export class ConfigError extends Error {
  readonly refused: boolean;

  constructor(message: string, refused = false) {
    super(message);
    this.name = "ConfigError";
    this.refused = refused;
  }
}

export type CompareProviderName = "local" | "planetscale";

export interface RunnerConfig {
  readonly environment: EvidenceEnvironment;
  /** The backup's BACKUP_LABEL: the `<env>` of `mongo/<env>-<stamp>.archive.gz`. */
  readonly archiveLabel: string;
  readonly database: string;
  /** local | planetscale. */
  readonly provider: CompareProviderName;
  /** The local provider's exported snapshot id; null with planetscale. */
  readonly snapshot: string | null;
  /** Where the night's manifest and signature live in the store. */
  readonly manifestPrefix: string;
  /** YYYY-MM-DD, or null for the UTC date of the run's start. */
  readonly night: string | null;
  readonly waitDeadlineMs: number;
  /** An absolute directory for the night's exit evidence, or null. */
  readonly evidenceDir: string | null;
  readonly deadmanUrl: string | null;
  /** COMPARE_RUN_ID, or null to derive one per run. */
  readonly runId: string | null;
  /** COMPARE_REGISTER_FILE: passed as --register. Null: no disposition register. */
  readonly registerFile: string | null;
  /** COMPARE_REGISTER_STATUS, or 'signed' when a register file is set. */
  readonly registerStatus: RegisterStatusMode | null;
}

/** Two hours: well inside one day, so a stuck night never overlaps the next. */
const DEFAULT_WAIT_DEADLINE_SECONDS = 7_200;
/**
 * Twenty hours: below the daily cron's 24, leaving the last attempt (an
 * archive download and a compare) time to end before the next tick starts.
 */
const MAX_WAIT_DEADLINE_SECONDS = 72_000;
/** mongo-r2-backup.sh's BACKUP_LABEL as the archive key rule allows it. */
const LABEL = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** One or more `segment/`: no leading slash, no dot, so never `..`. */
const KEY_PREFIX = /^(?:[a-z0-9][a-z0-9_-]*\/)+$/;
const NIGHT = /^\d{4}-\d{2}-\d{2}$/;
const SECONDS = /^(?:0|[1-9][0-9]{0,5})$/;

/** The set value of `name`, or null when it is unset or empty. */
export function setValue(env: Env, name: string): string | null {
  const value = env[name];
  return value === undefined || value === "" ? null : value;
}

function required(env: Env, name: string): string {
  const value = setValue(env, name);
  if (value === null) throw new ConfigError(`${name} is not set`);
  return value;
}

/**
 * The provider check, first and alone, as main does it. `local` needs a
 * snapshot id; `planetscale` needs the COMPARE_PLANETSCALE_* token set
 * (checked again in main before any restore).
 */
function checkProvider(env: Env): CompareProviderName {
  const provider = required(env, "COMPARE_PROVIDER");
  if (provider !== "local" && provider !== "planetscale") {
    throw new ConfigError("COMPARE_PROVIDER must be local or planetscale");
  }
  return provider;
}

/**
 * What main checks before any connection, checked again with main's own
 * validators and the same exit codes, before the runner fetches anything:
 * the fallback flags (enabled: exit 4, fallback-not-built), COMPARE_PG_URL
 * (sslmode=verify-full), the canary public key, and the disposition register
 * (COMPARE_REGISTER_FILE / COMPARE_HMAC_KEY_FILE). main runs every check again.
 */
function checkNightEnv(env: Env): void {
  try {
    if (fallbackAuthorityFromEnv(env).enabled) {
      throw new ConfigError(
        "refused: fallback-not-built (the plan section 7.4 production recheck is not built; it needs a Gate-2 read)",
        true,
      );
    }
  } catch (error) {
    if (!(error instanceof FallbackError)) throw error;
    throw new ConfigError(`COMPARE_FALLBACK_RECHECK: ${error.code}`);
  }
  try {
    verifiedPgUrlFromEnv(env, "COMPARE_PG_URL");
  } catch (error) {
    if (!(error instanceof PgUrlError)) throw error;
    throw new ConfigError(error.message);
  }
  const verifier = verifierFromEnv(env);
  if ("refused" in verifier) throw new ConfigError(verifier.refused);
}

function checkRegister(env: Env): { registerFile: string | null; registerStatus: RegisterStatusMode | null } {
  const registerFile = setValue(env, "COMPARE_REGISTER_FILE");
  const registerStatus = setValue(env, "COMPARE_REGISTER_STATUS");
  const hmacKeyFile = setValue(env, "COMPARE_HMAC_KEY_FILE");
  if (registerFile === null) {
    if (registerStatus !== null) {
      throw new ConfigError("COMPARE_REGISTER_STATUS is set without COMPARE_REGISTER_FILE");
    }
    if (hmacKeyFile !== null) {
      throw new ConfigError("COMPARE_HMAC_KEY_FILE is set without COMPARE_REGISTER_FILE");
    }
    return { registerFile: null, registerStatus: null };
  }
  if (!isAbsolute(registerFile)) {
    throw new ConfigError("COMPARE_REGISTER_FILE must be an absolute path (not echoed)");
  }
  if (registerStatus !== null && registerStatus !== "signed" && registerStatus !== "any") {
    throw new ConfigError("COMPARE_REGISTER_STATUS must be signed or any");
  }
  const status: RegisterStatusMode = registerStatus === "any" ? "any" : "signed";
  try {
    loadDisposition({
      registerFile,
      registerStatus: status,
      ...(hmacKeyFile === null ? {} : { hmacKeyFile }),
    });
  } catch (error) {
    if (!(error instanceof DispositionInputError)) throw error;
    const source = error.code.startsWith("hmac-key-") ? "COMPARE_HMAC_KEY_FILE" : "COMPARE_REGISTER_FILE";
    throw new ConfigError(`${source}: ${error.message}`);
  }
  return { registerFile, registerStatus: status };
}

export function runnerConfigFromEnv(env: Env): RunnerConfig {
  const provider = checkProvider(env);
  let snapshot: string | null = null;
  if (provider === "local") {
    snapshot = required(env, "COMPARE_SNAPSHOT");
    if (!SNAPSHOT_ID.test(snapshot)) throw new ConfigError("COMPARE_SNAPSHOT is not a snapshot id (not echoed)");
  } else if (setValue(env, "COMPARE_SNAPSHOT") !== null) {
    throw new ConfigError("COMPARE_SNAPSHOT is only valid with COMPARE_PROVIDER=local");
  } else {
    // Fail closed before any R2 fetch: same COMPARE_PLANETSCALE_* rules main uses.
    try {
      planetScaleApiConfigFromEnv(env);
    } catch (error) {
      if (error instanceof PlanetScaleApiError) {
        throw new ConfigError(`COMPARE_PLANETSCALE_*: ${error.code}`);
      }
      throw error;
    }
  }
  const database = required(env, "COMPARE_DATABASE");
  if (!isUserDatabase(database)) throw new ConfigError("COMPARE_DATABASE is not a user database name (not echoed)");
  const environment = required(env, "COMPARE_ENVIRONMENT");
  if (!isEvidenceEnvironment(environment)) throw new ConfigError("COMPARE_ENVIRONMENT must be preview or production");
  const archiveLabel = required(env, "COMPARE_ARCHIVE_LABEL");
  if (!LABEL.test(archiveLabel)) {
    throw new ConfigError("COMPARE_ARCHIVE_LABEL is not a backup label: lowercase letters and digits in dash-separated words (not echoed)");
  }
  const manifestPrefix = required(env, "COMPARE_MANIFEST_PREFIX");
  if (!KEY_PREFIX.test(manifestPrefix)) {
    throw new ConfigError("COMPARE_MANIFEST_PREFIX is not a key prefix: lowercase segments each ending in / (not echoed)");
  }
  const night = setValue(env, "COMPARE_NIGHT");
  if (night !== null && !(NIGHT.test(night) && isCalendarDate(night))) {
    throw new ConfigError("COMPARE_NIGHT is not a calendar date YYYY-MM-DD (not echoed)");
  }
  const deadlineText = setValue(env, "COMPARE_WAIT_DEADLINE_SECONDS") ?? String(DEFAULT_WAIT_DEADLINE_SECONDS);
  if (!SECONDS.test(deadlineText)) {
    throw new ConfigError("COMPARE_WAIT_DEADLINE_SECONDS must be a whole number of seconds (not echoed)");
  }
  if (Number(deadlineText) > MAX_WAIT_DEADLINE_SECONDS) {
    throw new ConfigError(`COMPARE_WAIT_DEADLINE_SECONDS must be at most ${MAX_WAIT_DEADLINE_SECONDS}`);
  }
  const evidenceDir = setValue(env, "COMPARE_EVIDENCE_DIR");
  if (evidenceDir !== null && !isAbsolute(evidenceDir)) {
    throw new ConfigError("COMPARE_EVIDENCE_DIR must be an absolute path (not echoed)");
  }
  const deadmanUrl = setValue(env, "COMPARE_DEADMAN_URL");
  if (deadmanUrl !== null && !isHttps(deadmanUrl)) {
    throw new ConfigError("COMPARE_DEADMAN_URL must be an https URL (not echoed)");
  }
  const runId = setValue(env, "COMPARE_RUN_ID");
  if (runId !== null && !isRunId(runId)) {
    throw new ConfigError("COMPARE_RUN_ID is not 1 to 128 of A-Z a-z 0-9 . _ - (not echoed)");
  }
  checkNightEnv(env);
  const register = checkRegister(env);
  return {
    environment,
    archiveLabel,
    database,
    provider,
    snapshot,
    manifestPrefix,
    night,
    waitDeadlineMs: Number(deadlineText) * 1000,
    evidenceDir,
    deadmanUrl,
    runId,
    registerFile: register.registerFile,
    registerStatus: register.registerStatus,
  };
}

function isHttps(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}
