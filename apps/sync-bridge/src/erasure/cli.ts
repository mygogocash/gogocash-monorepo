/**
 * The erasure-ledger replay CLI (I9; #3390; plan §8 step 9).
 *
 *   node bin/erasure-replay.ts --environment <preview|production> --operator <name>
 *     (--restore-point <ISO8601> | --t-rb <ISO8601>)
 *     [--apply --confirm-plan-digest <plan_digest>]
 *
 * Dry-run is the default and writes nothing. It prints the plan, plan_digest,
 * and a dual-store presence scan; exit is non-zero unless the scan is clean
 * (`erased_subjects_present=0`). `--apply` needs `--confirm-plan-digest`
 * (one digest approves one apply), matching bin/flip.ts. The privileged
 * Postgres URL comes from SYNC_BRIDGE_FLIP_PG_URL only. Optional
 * SYNC_BRIDGE_MONGO_URI enables the Mongo half of the scan and ledger sync.
 * Output is value-free: steps, counts, digests, result codes — never a
 * document value, HMAC, user id or connection string.
 *
 * bin/erasure-replay.ts stays off src/main.ts (beside flip and export-evidence).
 */
import type { Db } from "mongodb";

import {
  ConfigError,
  FLIP_PG_ENV,
  MONGO_ENV,
  parseFlipPgUrl,
  parseOptionalMongoUri,
  type Environment,
  type MongoTarget,
  type PgTarget,
} from "../config.ts";
import { formatSteps, PlanError } from "../flip/plan.ts";
import type { SqlClient } from "../sql/client.ts";
import { listErasureEntriesNewerThan, type ErasureLedgerEntry } from "./ledger.ts";
import { listMongoErasureEntriesNewerThan } from "./mongo-ledger.ts";
import {
  runErasureReplay,
  type ErasureReplayResult,
} from "./replay.ts";
import { scanErasedSubjects, type ErasureScanResult } from "./scan.ts";

export const ERASURE_EXIT = {
  OK: 0,
  /** Usage, configuration or input refusal; nothing connected, nothing written. */
  USAGE: 2,
  /** plan-digest-mismatch or confirmation-required; nothing written. */
  DIGEST: 3,
  /** A planner refusal, stop, or unclean scan; see the printed code. */
  REFUSED: 4,
  /** A connect or unexpected planner failure. */
  FAILED: 5,
} as const;

export interface ErasureCliPorts {
  readonly sql: SqlClient;
  /** Mongo application database when SYNC_BRIDGE_MONGO_URI is set. */
  readonly mongo: Db | null;
  close(): Promise<void>;
}

export interface ErasureCliConfig {
  readonly environment: Environment;
  readonly operator: string;
  readonly restorePoint: Date;
  readonly apply: boolean;
  readonly confirmPlanDigest: string | undefined;
  readonly pg: PgTarget;
  readonly mongo: MongoTarget | null;
}

export interface Writer {
  write(chunk: string): unknown;
}

export interface ErasureCliDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdout: Writer;
  readonly stderr: Writer;
  now(): Date;
  connect(config: ErasureCliConfig): Promise<ErasureCliPorts>;
}

const USAGE_TEXT =
  `usage: erasure-replay --environment <preview|production> --operator <name> ` +
  `(--restore-point <ISO8601> | --t-rb <ISO8601>) ` +
  `[--apply --confirm-plan-digest <plan_digest>] ` +
  `(Postgres from ${FLIP_PG_ENV}; optional Mongo from ${MONGO_ENV})`;

const CONNECTION_STRING = /[a-z][a-z0-9+.-]*:\/\//i;
const PLAN_DIGEST = /^[0-9a-f]{16}$/;
const OPERATOR = /^[a-z0-9._-]{1,64}$/;
const ENVIRONMENTS: readonly string[] = ["preview", "production"];
const ERROR_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const CODE_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

function parseRestorePoint(raw: string): Date {
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    throw new UsageError("--restore-point / --t-rb must be ISO 8601 UTC (value not echoed)");
  }
  return date;
}

function parseArgs(argv: readonly string[]): Omit<ErasureCliConfig, "pg" | "mongo"> {
  if (argv.some((arg) => CONNECTION_STRING.test(arg))) {
    throw new UsageError(
      `a connection string was passed as an argument (not echoed); the erasure-replay CLI reads ${FLIP_PG_ENV} and optional ${MONGO_ENV} only`,
    );
  }

  let apply = false;
  let dryRun = false;
  const values = new Map<string, string>();
  const VALUE_FLAGS = new Set([
    "--environment",
    "--operator",
    "--restore-point",
    "--t-rb",
    "--confirm-plan-digest",
  ]);

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (!arg.startsWith("-")) {
      throw new UsageError(USAGE_TEXT);
    }
    const eq = arg.indexOf("=");
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const inline = eq === -1 ? undefined : arg.slice(eq + 1);

    if (flag === "--apply" || flag === "--dry-run") {
      if (inline !== undefined) throw new UsageError(`${flag} takes no value`);
      if (flag === "--apply") apply = true;
      else dryRun = true;
      continue;
    }
    if (!VALUE_FLAGS.has(flag)) throw new UsageError(`unknown flag (not echoed). ${USAGE_TEXT}`);
    let value = inline;
    if (value === undefined) {
      const next = argv[index + 1];
      if (next !== undefined && !next.startsWith("--")) {
        value = next;
        index += 1;
      }
    }
    if (value === undefined || value === "") throw new UsageError(`${flag} needs a value`);
    if (values.has(flag)) throw new UsageError(`${flag} was given more than once`);
    values.set(flag, value);
  }

  // --dry-run beats --apply, as flip / ops-run do: ambiguity must never write.
  if (dryRun) apply = false;

  const environment = values.get("--environment");
  const operator = values.get("--operator");
  const restoreRaw = values.get("--restore-point") ?? values.get("--t-rb");
  if (environment === undefined || operator === undefined || restoreRaw === undefined) {
    throw new UsageError(USAGE_TEXT);
  }
  if (values.has("--restore-point") && values.has("--t-rb")) {
    throw new UsageError("name exactly one of --restore-point or --t-rb");
  }
  if (!ENVIRONMENTS.includes(environment)) {
    throw new UsageError("--environment must be preview or production (value not echoed)");
  }
  if (!OPERATOR.test(operator)) {
    throw new UsageError("--operator is lower-case [a-z0-9._-]{1,64} (value not echoed)");
  }
  const restorePoint = parseRestorePoint(restoreRaw);
  const confirmPlanDigest = values.get("--confirm-plan-digest");
  if (confirmPlanDigest !== undefined && !PLAN_DIGEST.test(confirmPlanDigest)) {
    throw new UsageError(
      "--confirm-plan-digest must be the 16 hex characters printed as plan_digest (value not echoed)",
    );
  }
  if (apply && confirmPlanDigest === undefined) {
    throw new UsageError("--apply needs --confirm-plan-digest (one digest approves one apply)");
  }
  if (!apply && !dryRun && confirmPlanDigest !== undefined) {
    throw new UsageError("--confirm-plan-digest is only for --apply");
  }

  return {
    environment: environment as Environment,
    operator,
    restorePoint,
    apply,
    confirmPlanDigest,
  };
}

function errorName(error: unknown): string {
  return error instanceof Error && ERROR_NAME.test(error.name) ? error.name : "non-Error";
}

function printableCode(code: string | null): string {
  return code !== null && CODE_SHAPE.test(code) ? code : "unknown";
}

function printPlan(
  out: (line: string) => void,
  environment: Environment,
  digest: string,
  steps: Parameters<typeof formatSteps>[0],
): void {
  out(`erasure-replay plan on ${environment}`);
  for (const line of formatSteps(steps)) out(line);
  out(`plan_digest: ${digest}`);
}

function printScan(out: (line: string) => void, scan: ErasureScanResult): void {
  const mongo =
    scan.mongoPresent === null ? "mongo=skipped" : `mongo_present=${scan.mongoPresent}`;
  out(
    `scan: erased_subjects_present=${scan.erasedSubjectsPresent} scanned=${scan.scanned} ` +
      `postgres_present=${scan.postgresPresent} ${mongo}`,
  );
}

function exitOfResult(result: ErasureReplayResult): number {
  switch (result.result) {
    case "dry-run":
    case "applied":
    case "already-applied":
      return ERASURE_EXIT.OK;
    case "refused":
      if (result.code === "confirmation-required" || result.code === "plan-digest-mismatch") {
        return ERASURE_EXIT.DIGEST;
      }
      return ERASURE_EXIT.REFUSED;
    case "stopped":
      return ERASURE_EXIT.REFUSED;
    default: {
      const exhaustive: never = result.result;
      return exhaustive;
    }
  }
}

async function scanForDryRun(
  sql: SqlClient,
  restorePoint: Date,
  mongo: Db | null,
): Promise<ErasureScanResult> {
  let entries: readonly ErasureLedgerEntry[];
  if (mongo !== null) {
    entries = await listMongoErasureEntriesNewerThan(mongo, restorePoint);
  } else {
    entries = await listErasureEntriesNewerThan(sql, restorePoint);
  }
  return scanErasedSubjects(sql, entries, mongo ?? undefined);
}

/** The erasure-replay CLI. Returns an exit code; never throws for expected failures. */
export async function erasureReplayMain(argv: readonly string[], deps: ErasureCliDeps): Promise<number> {
  const out = (line: string) => deps.stdout.write(`erasure-replay: ${line}\n`);
  const err = (line: string) => deps.stderr.write(`erasure-replay: ${line}\n`);

  let partial: Omit<ErasureCliConfig, "pg" | "mongo">;
  let pg: PgTarget;
  let mongoTarget: MongoTarget | null;
  try {
    partial = parseArgs(argv);
    pg = parseFlipPgUrl(deps.env);
    mongoTarget = parseOptionalMongoUri(deps.env);
  } catch (error) {
    if (error instanceof UsageError) {
      err(`USAGE: ${error.message}`);
      return ERASURE_EXIT.USAGE;
    }
    if (error instanceof ConfigError) {
      err(`${error.code}: ${error.message}`);
      return ERASURE_EXIT.USAGE;
    }
    throw error;
  }

  const config: ErasureCliConfig = { ...partial, pg, mongo: mongoTarget };
  let ports: ErasureCliPorts;
  try {
    ports = await deps.connect(config);
  } catch (error) {
    err(`could not prepare the target (${errorName(error)}); nothing was written`);
    return ERASURE_EXIT.FAILED;
  }

  try {
    const result = await runErasureReplay(
      ports.sql,
      {
        environment: config.environment,
        pgFingerprint: config.pg.fingerprint,
        operator: config.operator,
        restorePoint: config.restorePoint,
      },
      {
        apply: config.apply,
        confirmPlanDigest: config.confirmPlanDigest,
        mongo: ports.mongo ?? undefined,
        mongoLedger: ports.mongo ?? undefined,
        now: deps.now(),
      },
    );

    printPlan(out, config.environment, result.plan.digest, result.plan.steps);
    out(`result: ${result.result}`);
    if (result.code !== null) out(`code: ${printableCode(result.code)}`);
    if (result.detail !== null && CODE_SHAPE.test(result.detail)) out(`detail: ${result.detail}`);
    if (result.applied > 0) out(`applied: ${result.applied}`);

    if (result.scan !== null) {
      printScan(out, result.scan);
    } else if (result.result === "dry-run") {
      const scan = await scanForDryRun(ports.sql, config.restorePoint, ports.mongo);
      printScan(out, scan);
      if (scan.erasedSubjectsPresent !== 0) {
        out(`code: scan-not-zero`);
        return ERASURE_EXIT.REFUSED;
      }
    }

    if (result.ledgerDraft !== null) {
      out("ledger draft:");
      deps.stdout.write(`${result.ledgerDraft}`);
    }
    return exitOfResult(result);
  } catch (error) {
    if (error instanceof PlanError) {
      err(
        `refusing erasure-replay (${error.code}${error.message === error.code ? "" : `: ${error.message}`}); nothing was written`,
      );
      return ERASURE_EXIT.USAGE;
    }
    err(`could not run erasure-replay (${errorName(error)}); see the store state`);
    return ERASURE_EXIT.FAILED;
  } finally {
    await ports.close();
  }
}
