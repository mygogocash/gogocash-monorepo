/**
 * The pre-flip re-seed runbook CLI (plan §7.3; docs/migration/reseed-runbook.md).
 *
 *   node bin/reseed.ts --environment <preview|production> --operator <name>
 *     --archive-key <key> --old-target-fingerprint <16hex>
 *     [--apply --confirm-plan-digest <plan_digest>]
 *
 * Dry-run is the default and writes nothing. It prints the plan and
 * plan_digest. `--apply` needs `--confirm-plan-digest` (one digest approves
 * one apply), matching bin/flip.ts. The new-target Postgres URL comes from
 * SYNC_BRIDGE_FLIP_PG_URL only; its fingerprint is the plan's new target.
 * Apply needs load/stream/verify hooks (injected by the bin or tests); the
 * Hyperdrive switch stays PENDING unless a test hook is supplied. Output is
 * value-free: steps, digests, result codes — never a document value, resume
 * token or connection string.
 *
 * bin/reseed.ts stays off src/main.ts (beside flip and erasure-replay).
 */
import {
  ConfigError,
  FLIP_PG_ENV,
  parseFlipPgUrl,
  type Environment,
  type PgTarget,
} from "../config.ts";
import { formatSteps, PlanError } from "../flip/plan.ts";
import type { SqlClient } from "../sql/client.ts";
import {
  runReseedRunbook,
  type ReseedRunbookHooks,
  type ReseedRunbookResult,
} from "./runbook.ts";

export const RESEED_EXIT = {
  OK: 0,
  /** Usage, configuration or input refusal; nothing connected, nothing written. */
  USAGE: 2,
  /** plan-digest-mismatch or confirmation-required; nothing written. */
  DIGEST: 3,
  /** A planner refusal or stop; see the printed code. */
  REFUSED: 4,
  /** A connect or unexpected planner failure. */
  FAILED: 5,
} as const;

export interface ReseedCliPorts {
  readonly sql: SqlClient;
  close(): Promise<void>;
}

export interface ReseedCliConfig {
  readonly environment: Environment;
  readonly operator: string;
  readonly archiveKey: string;
  readonly oldTargetFingerprint: string;
  readonly apply: boolean;
  readonly confirmPlanDigest: string | undefined;
  readonly pg: PgTarget;
}

export interface Writer {
  write(chunk: string): unknown;
}

export interface ReseedCliDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdout: Writer;
  readonly stderr: Writer;
  connect(config: ReseedCliConfig): Promise<ReseedCliPorts>;
  /**
   * Apply only: loadArchive / stream / verify (and optional switchHyperdrive).
   * Dry-run never calls this. When apply returns undefined, the planner
   * refuses with hooks-missing (the Hyperdrive step stays PENDING).
   */
  buildHooks(
    config: ReseedCliConfig,
  ): Promise<ReseedRunbookHooks | undefined>;
}

const USAGE_TEXT =
  `usage: reseed --environment <preview|production> --operator <name> ` +
  `--archive-key <key> --old-target-fingerprint <16hex> ` +
  `[--apply --confirm-plan-digest <plan_digest>] ` +
  `(new-target connection string from ${FLIP_PG_ENV} only)`;

const CONNECTION_STRING = /[a-z][a-z0-9+.-]*:\/\//i;
const PLAN_DIGEST = /^[0-9a-f]{16}$/;
const FINGERPRINT = /^[0-9a-f]{16}$/;
const OPERATOR = /^[a-z0-9._-]{1,64}$/;
const ARCHIVE_KEY = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,255}$/;
const ENVIRONMENTS: readonly string[] = ["preview", "production"];
const ERROR_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const CODE_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

function parseArgs(argv: readonly string[]): Omit<ReseedCliConfig, "pg"> {
  if (argv.some((arg) => CONNECTION_STRING.test(arg))) {
    throw new UsageError(
      `a connection string was passed as an argument (not echoed); the reseed CLI reads ${FLIP_PG_ENV} only`,
    );
  }

  let apply = false;
  let dryRun = false;
  const values = new Map<string, string>();
  const VALUE_FLAGS = new Set([
    "--environment",
    "--operator",
    "--archive-key",
    "--old-target-fingerprint",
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

  if (dryRun) apply = false;

  const environment = values.get("--environment");
  const operator = values.get("--operator");
  const archiveKey = values.get("--archive-key");
  const oldTargetFingerprint = values.get("--old-target-fingerprint");
  if (
    environment === undefined ||
    operator === undefined ||
    archiveKey === undefined ||
    oldTargetFingerprint === undefined
  ) {
    throw new UsageError(USAGE_TEXT);
  }
  if (!ENVIRONMENTS.includes(environment)) {
    throw new UsageError("--environment must be preview or production (value not echoed)");
  }
  if (!OPERATOR.test(operator)) {
    throw new UsageError("--operator is lower-case [a-z0-9._-]{1,64} (value not echoed)");
  }
  if (!ARCHIVE_KEY.test(archiveKey)) {
    throw new UsageError("--archive-key shape refused (value not echoed)");
  }
  if (!FINGERPRINT.test(oldTargetFingerprint)) {
    throw new UsageError("--old-target-fingerprint must be 16 hex characters (value not echoed)");
  }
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
    archiveKey,
    oldTargetFingerprint,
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
  out(`reseed plan on ${environment}`);
  for (const line of formatSteps(steps)) out(line);
  out(`plan_digest: ${digest}`);
}

function exitOfResult(result: ReseedRunbookResult): number {
  switch (result.result) {
    case "dry-run":
    case "applied":
      return RESEED_EXIT.OK;
    case "refused":
      if (result.code === "confirmation-required" || result.code === "plan-digest-mismatch") {
        return RESEED_EXIT.DIGEST;
      }
      return RESEED_EXIT.REFUSED;
    case "stopped":
      return RESEED_EXIT.REFUSED;
    default: {
      const exhaustive: never = result.result;
      return exhaustive;
    }
  }
}

/** The reseed CLI. Returns an exit code; never throws for expected failures. */
export async function reseedMain(argv: readonly string[], deps: ReseedCliDeps): Promise<number> {
  const out = (line: string) => deps.stdout.write(`reseed: ${line}\n`);
  const err = (line: string) => deps.stderr.write(`reseed: ${line}\n`);

  let partial: Omit<ReseedCliConfig, "pg">;
  let pg: PgTarget;
  try {
    partial = parseArgs(argv);
    pg = parseFlipPgUrl(deps.env);
  } catch (error) {
    if (error instanceof UsageError) {
      err(`USAGE: ${error.message}`);
      return RESEED_EXIT.USAGE;
    }
    if (error instanceof ConfigError) {
      err(`${error.code}: ${error.message}`);
      return RESEED_EXIT.USAGE;
    }
    throw error;
  }

  if (partial.oldTargetFingerprint === pg.fingerprint) {
    err("USAGE: --old-target-fingerprint must differ from the connected new target (value not echoed)");
    return RESEED_EXIT.USAGE;
  }

  const config: ReseedCliConfig = { ...partial, pg };
  let ports: ReseedCliPorts;
  try {
    ports = await deps.connect(config);
  } catch (error) {
    err(`could not prepare the target (${errorName(error)}); nothing was written`);
    return RESEED_EXIT.FAILED;
  }

  try {
    const hooks = config.apply ? await deps.buildHooks(config) : undefined;
    const result = await runReseedRunbook(
      ports.sql,
      {
        environment: config.environment,
        pgFingerprint: config.pg.fingerprint,
        operator: config.operator,
        archiveKey: config.archiveKey,
        oldTargetFingerprint: config.oldTargetFingerprint,
        newTargetFingerprint: config.pg.fingerprint,
      },
      {
        apply: config.apply,
        confirmPlanDigest: config.confirmPlanDigest,
        hooks,
      },
    );

    printPlan(out, config.environment, result.plan.digest, result.steps);
    out(`result: ${result.result}`);
    if (result.code !== null) out(`code: ${printableCode(result.code)}`);
    if (result.detail !== null && CODE_SHAPE.test(result.detail)) out(`detail: ${result.detail}`);
    if (result.diffs !== null) out(`diffs: ${result.diffs}`);
    out(`hyperdrive_pending: ${result.hyperdrivePending ? "yes" : "no"}`);
    return exitOfResult(result);
  } catch (error) {
    if (error instanceof PlanError) {
      err(
        `refusing reseed (${error.code}${error.message === error.code ? "" : `: ${error.message}`}); nothing was written`,
      );
      return RESEED_EXIT.USAGE;
    }
    err(`could not run reseed (${errorName(error)}); see the store state`);
    return RESEED_EXIT.FAILED;
  } finally {
    await ports.close();
  }
}
