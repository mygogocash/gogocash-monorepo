/**
 * The flip/rollback CLI (#3389; plan §8 and §8.1; docs/migration/reverse-flip-runbook.md).
 *
 *   node bin/flip.ts flip|rollback --environment <preview|production> --operator <name>
 *     --input <absolute path> [--apply --confirm-plan-digest <digest>]
 *
 * Dry-run is the default and writes nothing. `--apply` needs `--confirm-plan-digest`
 * (one digest approves one apply), matching apps/ops-run. The planners refuse a
 * digest that is not the live plan's (`plan-digest-mismatch`), and production
 * still needs a matching digest inside the planner. The Postgres URL comes from
 * SYNC_BRIDGE_FLIP_PG_URL only (config.ts parseFlipPgUrl). Output is
 * value-free: formatSteps lines, plan_digest, result codes, findings and the
 * ledger draft after an apply — never a document value, a resume token or a
 * connection string.
 *
 * bin/flip.ts stays off src/main.ts (beside export-evidence). Where flips run
 * and their privileged credential is founder item 3016-FD-EXEC.
 */
import { readFile } from "node:fs/promises";

import { ConfigError, FLIP_PG_ENV, parseFlipPgUrl, type Environment, type PgTarget } from "../config.ts";
import type { ReverseConsumer } from "../reverse/consumer.ts";
import type { SqlClient } from "../sql/client.ts";
import { runFlip, type FlipInput, type FlipResult } from "./flip.ts";
import {
  checkInputPath,
  FlipInputError,
  parseFlipFile,
  parseRollbackFile,
  type FlipFileInput,
  type RollbackFileInput,
} from "./input.ts";
import { findingLine, formatSteps, PlanError } from "./plan.ts";
import type { FlipPreflightFinding } from "./preflight.ts";
import { runRollback, type RollbackInput, type RollbackResult } from "./rollback.ts";

export const FLIP_EXIT = {
  OK: 0,
  /** Usage, configuration or input refusal; nothing connected, nothing written. */
  USAGE: 2,
  /** plan-digest-mismatch or confirmation-required; nothing written. */
  DIGEST: 3,
  /** A planner refusal or stop (preflight, grants, barrier, …); see the printed code. */
  REFUSED: 4,
  /** A connect or unexpected planner failure. */
  FAILED: 5,
} as const;

export type FlipCommand = "flip" | "rollback";

export interface FlipCliPorts {
  readonly sql: SqlClient;
  close(): Promise<void>;
}

export interface FlipCliConfig {
  readonly command: FlipCommand;
  readonly environment: Environment;
  readonly operator: string;
  readonly inputPath: string;
  readonly apply: boolean;
  readonly confirmPlanDigest: string | undefined;
  readonly pg: PgTarget;
}

export interface Writer {
  write(chunk: string): unknown;
}

export interface FlipCliDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdout: Writer;
  readonly stderr: Writer;
  now(): Date;
  connect(config: FlipCliConfig): Promise<FlipCliPorts>;
  /**
   * Rollback only: the consumer whose `drain` step 2 calls. Dry-run still
   * needs a drain function (the planner checks it before any query); tests
   * inject a stub or the suite's consumer. bin/flip.ts wires the reverse
   * mirror's consumer when contracted namespaces exist.
   */
  buildConsumer(
    sql: SqlClient,
    input: RollbackFileInput,
    options: { readonly apply: boolean },
  ): Promise<{ readonly consumer: Pick<ReverseConsumer, "drain">; close(): Promise<void> }>;
  readInputFile?(path: string): Promise<string>;
}

const USAGE_TEXT =
  `usage: flip|rollback --environment <preview|production> --operator <name> --input <absolute path> ` +
  `[--apply --confirm-plan-digest <plan_digest>] (connection string from ${FLIP_PG_ENV} only)`;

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

function parseArgs(argv: readonly string[]): Omit<FlipCliConfig, "pg"> {
  if (argv.some((arg) => CONNECTION_STRING.test(arg))) {
    throw new UsageError(
      `a connection string was passed as an argument (not echoed); the flip CLI reads ${FLIP_PG_ENV} only`,
    );
  }

  let command: FlipCommand | null = null;
  let apply = false;
  let dryRun = false;
  const values = new Map<string, string>();
  const VALUE_FLAGS = new Set(["--environment", "--operator", "--input", "--confirm-plan-digest"]);

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (!arg.startsWith("-")) {
      if (command !== null) throw new UsageError("name exactly one of flip or rollback");
      if (arg !== "flip" && arg !== "rollback") throw new UsageError(USAGE_TEXT);
      command = arg;
      continue;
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

  if (command === null) throw new UsageError(USAGE_TEXT);
  // --dry-run beats --apply, as apps/ops-run does: ambiguity must never write.
  if (dryRun) apply = false;

  const environment = values.get("--environment");
  const operator = values.get("--operator");
  const inputPath = checkInputPath(values.get("--input"));
  if (environment === undefined || operator === undefined) throw new UsageError(USAGE_TEXT);
  if (!ENVIRONMENTS.includes(environment)) {
    throw new UsageError("--environment must be preview or production (value not echoed)");
  }
  if (!OPERATOR.test(operator)) {
    throw new UsageError("--operator is lower-case [a-z0-9._-]{1,64} (value not echoed)");
  }
  const confirmPlanDigest = values.get("--confirm-plan-digest");
  if (confirmPlanDigest !== undefined && !PLAN_DIGEST.test(confirmPlanDigest)) {
    throw new UsageError("--confirm-plan-digest must be the 16 hex characters printed as plan_digest (value not echoed)");
  }
  if (apply && confirmPlanDigest === undefined) {
    throw new UsageError("--apply needs --confirm-plan-digest (one digest approves one apply)");
  }
  // When --dry-run beats --apply the digest flag is ignored, as ops-run does.
  if (!apply && !dryRun && confirmPlanDigest !== undefined) {
    throw new UsageError("--confirm-plan-digest is only for --apply");
  }

  return {
    command,
    environment: environment as Environment,
    operator,
    inputPath,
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
  label: string,
  environment: Environment,
  digest: string,
  steps: Parameters<typeof formatSteps>[0],
  findings: readonly FlipPreflightFinding[],
): void {
  out(`${label} plan on ${environment}`);
  for (const line of formatSteps(steps)) out(line);
  for (const finding of findings) out(`finding ${findingLine(finding)}`);
  out(`plan_digest: ${digest}`);
}

function exitOfResult(result: FlipResult | RollbackResult): number {
  switch (result.result) {
    case "dry-run":
    case "applied":
    case "already-applied":
      return FLIP_EXIT.OK;
    case "refused":
      if (result.code === "confirmation-required" || result.code === "plan-digest-mismatch") {
        return FLIP_EXIT.DIGEST;
      }
      return FLIP_EXIT.REFUSED;
    case "stopped":
      return FLIP_EXIT.REFUSED;
    default: {
      const exhaustive: never = result.result;
      return exhaustive;
    }
  }
}

function flipInputOf(config: FlipCliConfig, file: FlipFileInput): FlipInput {
  return {
    environment: config.environment,
    pgFingerprint: config.pg.fingerprint,
    operator: config.operator,
    route: file.route,
    scope: file.scope,
    specs: file.specs,
    appRoles: file.appRoles,
    dmlRole: file.dmlRole,
    barrier: {
      database: file.barrier.database,
      id: file.barrier.id,
      clusterTime: file.barrier.clusterTime,
    },
    barrierWait: { timeoutMs: file.barrierTimeoutSeconds * 1000 },
    constraints: file.constraints,
    grantRoles: file.grantRoles,
  };
}

function rollbackInputOf(
  config: FlipCliConfig,
  file: RollbackFileInput,
  consumer: Pick<ReverseConsumer, "drain">,
): RollbackInput {
  return {
    environment: config.environment,
    pgFingerprint: config.pg.fingerprint,
    operator: config.operator,
    route: file.route,
    scope: file.scope,
    specs: file.specs,
    appRoles: file.appRoles,
    fenceRoles: file.fenceRoles,
    consumer,
    maxBatches: file.maxBatches,
    grantRoles: file.grantRoles,
  };
}

/** The flip/rollback CLI. Returns an exit code; never throws for expected failures. */
export async function flipMain(argv: readonly string[], deps: FlipCliDeps): Promise<number> {
  const out = (line: string) => deps.stdout.write(`flip: ${line}\n`);
  const err = (line: string) => deps.stderr.write(`flip: ${line}\n`);

  let partial: Omit<FlipCliConfig, "pg">;
  let pg: PgTarget;
  try {
    partial = parseArgs(argv);
    pg = parseFlipPgUrl(deps.env);
  } catch (error) {
    if (error instanceof UsageError || error instanceof FlipInputError) {
      err(`${error instanceof FlipInputError ? error.code : "USAGE"}: ${error.message}`);
      return FLIP_EXIT.USAGE;
    }
    if (error instanceof ConfigError) {
      err(`${error.code}: ${error.message}`);
      return FLIP_EXIT.USAGE;
    }
    throw error;
  }

  const config: FlipCliConfig = { ...partial, pg };
  const read = deps.readInputFile ?? ((path: string) => readFile(path, "utf8"));
  let fileText: string;
  try {
    fileText = await read(config.inputPath);
  } catch {
    err("INPUT_UNREADABLE: --input could not be read (path not echoed)");
    return FLIP_EXIT.USAGE;
  }

  let ports: FlipCliPorts;
  try {
    ports = await deps.connect(config);
  } catch (error) {
    err(`could not prepare the target (${errorName(error)}); nothing was written`);
    return FLIP_EXIT.FAILED;
  }

  let consumerClose: (() => Promise<void>) | null = null;
  try {
    if (config.command === "flip") {
      let file: FlipFileInput;
      try {
        file = parseFlipFile(fileText);
      } catch (error) {
        if (!(error instanceof FlipInputError)) throw error;
        err(`${error.code}: ${error.message}`);
        return FLIP_EXIT.USAGE;
      }
      const result = await runFlip(ports.sql, flipInputOf(config, file), {
        apply: config.apply,
        confirmPlanDigest: config.confirmPlanDigest,
        now: deps.now,
      });
      printPlan(out, "flip", config.environment, result.plan.digest, result.steps, result.findings);
      out(`result: ${result.result}`);
      if (result.code !== null) out(`code: ${printableCode(result.code)}`);
      if (result.detail !== null && CODE_SHAPE.test(result.detail)) out(`detail: ${result.detail}`);
      if (result.ledgerDraft !== null) {
        out("ledger draft:");
        deps.stdout.write(`${result.ledgerDraft}`);
      }
      return exitOfResult(result);
    }

    let file: RollbackFileInput;
    try {
      file = parseRollbackFile(fileText);
    } catch (error) {
      if (!(error instanceof FlipInputError)) throw error;
      err(`${error.code}: ${error.message}`);
      return FLIP_EXIT.USAGE;
    }
    const built = await deps.buildConsumer(ports.sql, file, { apply: config.apply });
    consumerClose = () => built.close();
    const result = await runRollback(ports.sql, rollbackInputOf(config, file, built.consumer), {
      apply: config.apply,
      confirmPlanDigest: config.confirmPlanDigest,
      now: deps.now,
    });
    printPlan(out, "rollback", config.environment, result.plan.digest, result.steps, result.findings);
    out(`result: ${result.result}`);
    if (result.code !== null) out(`code: ${printableCode(result.code)}`);
    if (result.detail !== null && CODE_SHAPE.test(result.detail)) out(`detail: ${result.detail}`);
    if (result.terminated !== null) out(`terminated: ${result.terminated}`);
    if (result.drained !== null) {
      out(`drained: rows=${result.drained.rows} documents=${result.drained.documents} batches=${result.drained.batches}`);
    }
    if (result.postFence.length > 0) {
      out(
        `post_fence: ${result.postFence.map((row) => `${row.ns}/${row.group}=${row.rows}`).join(", ")}`,
      );
    }
    if (result.ledgerDraft !== null) {
      out("ledger draft:");
      deps.stdout.write(`${result.ledgerDraft}`);
    }
    return exitOfResult(result);
  } catch (error) {
    if (error instanceof PlanError) {
      err(`refusing ${config.command} (${error.code}${error.message === error.code ? "" : `: ${error.message}`}); nothing was written`);
      return FLIP_EXIT.USAGE;
    }
    err(`could not run ${config.command} (${errorName(error)}); see the store state`);
    return FLIP_EXIT.FAILED;
  } finally {
    await Promise.allSettled([ports.close(), consumerClose?.() ?? Promise.resolve()]);
  }
}
