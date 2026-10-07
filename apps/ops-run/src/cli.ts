/**
 * Argument parsing for ops-run. Pure: no I/O, no environment.
 *
 * Follows apps/api/scripts/purge-identity-document-fields.ts: dry-run is the
 * default, and `--dry-run` beats `--apply` in either order, because an
 * operator passing both is contradicting themselves and ambiguity must never
 * resolve to the destructive reading. Every error names a flag or a rule and
 * never echoes a value the operator typed.
 */
import { DIGEST_PATTERN, normalizeConfirmedDigest } from "./digest.ts";
import { ledgerValueViolations } from "./ledger-rules.ts";
import type { Environment } from "./types.ts";

/** Lower-case kebab, short enough that `ops-run/<step>/<operator>` fits MongoDB's 128-byte appName. */
export const STEP_ID_PATTERN = /^(?=.{1,48}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const OPERATOR_PATTERN = /^[a-z0-9._-]{1,64}$/;
/**
 * An object key in the private evidence bucket, 1 to 200 characters. No
 * scheme, so no URI can pass. The pre-apply dump writes the key as nested
 * directories, so every `/`-separated segment must be non-empty and neither
 * `.` nor `..`; the dump's sink applies this same pattern.
 */
export const EVIDENCE_KEY_PATTERN = /^(?=.{1,200}$)[A-Za-z0-9][A-Za-z0-9._-]*(?:\/(?!\.\.?(?:\/|$))[A-Za-z0-9._-]+)*$/;
/** `local` for a laptop run; otherwise the commit the image was built from, or the image digest. */
export const IMAGE_SHA_PATTERN = /^(?:local|[0-9a-f]{40}|sha256:[0-9a-f]{64})$/;
export const ENVIRONMENTS: readonly Environment[] = ["preview", "production"];

const CONNECTION_STRING = /mongodb(?:\+srv)?:\/\//i;
const PRINTABLE_FLAG = /^--?[a-z][a-z0-9-]{0,40}$/;

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export interface CliOptions {
  help: boolean;
  /** Matches STEP_ID_PATTERN; null only with --help. */
  stepId: string | null;
  /** True only when --apply was given and --dry-run was not. */
  apply: boolean;
  /** Both --apply and --dry-run were given, so the run is a dry-run. */
  dryRunOverride: boolean;
  /** `--post-apply`: a check judges the change just applied, not the steady state. main() allows it only for a check that accepts it. */
  postApply: boolean;
  /** Trimmed, lower-cased and 16 hex characters. */
  confirmPlanDigest: string | undefined;
  operator: string | undefined;
  environment: Environment | undefined;
  preApplyDump: string | undefined;
}

type ValueFlag = "confirmPlanDigest" | "operator" | "environment" | "preApplyDump";

const VALUE_FLAGS: ReadonlyMap<string, ValueFlag> = new Map<string, ValueFlag>([
  ["--confirm-plan-digest", "confirmPlanDigest"],
  ["--operator", "operator"],
  ["--environment", "environment"],
  ["--pre-apply-dump", "preApplyDump"],
]);

const printable = (flag: string) => (PRINTABLE_FLAG.test(flag) ? flag : "(not echoed)");

export function parseArgs(argv: readonly string[]): CliOptions {
  // Before anything else, so no later error can echo one.
  if (argv.some((arg) => CONNECTION_STRING.test(arg))) {
    throw new UsageError(
      "a connection string was passed as an argument (not echoed). ops-run reads it from OPS_RUN_MONGO_URI only, so it never lands in shell history or the process list.",
    );
  }

  let help = false;
  let apply = false;
  let dryRun = false;
  let postApply = false;
  let stepId: string | null = null;
  const values: Partial<Record<ValueFlag, string>> = {};

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (!arg.startsWith("-")) {
      if (stepId !== null) throw new UsageError("name exactly one step per run");
      stepId = arg;
      continue;
    }
    const eq = arg.indexOf("=");
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const inline = eq === -1 ? undefined : arg.slice(eq + 1);

    if (flag === "--apply" || flag === "--dry-run" || flag === "--post-apply" || flag === "--help" || flag === "-h") {
      if (inline !== undefined) throw new UsageError(`${flag} takes no value`);
      if (flag === "--apply") apply = true;
      else if (flag === "--dry-run") dryRun = true;
      else if (flag === "--post-apply") postApply = true;
      else help = true;
      continue;
    }

    const key = VALUE_FLAGS.get(flag);
    if (key === undefined) throw new UsageError(`unknown flag ${printable(flag)}`);
    let value = inline;
    if (value === undefined) {
      const next = argv[index + 1];
      if (next !== undefined && !next.startsWith("--")) {
        value = next;
        index += 1;
      }
    }
    if (value === undefined || value === "") throw new UsageError(`${flag} needs a value`);
    if (values[key] !== undefined) throw new UsageError(`${flag} was given more than once`);
    values[key] = value;
  }

  if (!help && stepId === null) throw new UsageError("name a step to run");
  if (stepId !== null && !STEP_ID_PATTERN.test(stepId)) {
    throw new UsageError("a step id is lower-case kebab, for example images-on (value not echoed)");
  }
  if (values.operator !== undefined && !OPERATOR_PATTERN.test(values.operator)) {
    throw new UsageError("--operator must be 1 to 64 of a-z, 0-9, '.', '_' or '-' (value not echoed)");
  }
  if (values.environment !== undefined && !(ENVIRONMENTS as readonly string[]).includes(values.environment)) {
    throw new UsageError("--environment must be preview or production");
  }
  const confirmPlanDigest = normalizeConfirmedDigest(values.confirmPlanDigest);
  if (confirmPlanDigest !== undefined && !DIGEST_PATTERN.test(confirmPlanDigest)) {
    throw new UsageError("--confirm-plan-digest must be the 16 hex characters printed as plan_digest");
  }
  if (values.preApplyDump !== undefined && !EVIDENCE_KEY_PATTERN.test(values.preApplyDump)) {
    throw new UsageError(
      "--pre-apply-dump must be an evidence-bucket key: letters, digits, '.', '_', '-' and '/', no scheme, starting with a letter or digit, " +
        "and no empty, '.' or '..' segment between slashes (value not echoed)",
    );
  }
  // Both land in the ledger draft, which must pass scripts/check-migration-ledger.mjs.
  // Checked here, before connecting, so the refusal costs nothing.
  for (const [flag, value] of [["--operator", values.operator], ["--pre-apply-dump", values.preApplyDump]] as const) {
    const rules = value === undefined ? [] : ledgerValueViolations(value);
    if (rules.length > 0) {
      throw new UsageError(
        `${flag} would be rejected by the ledger checker scripts/check-migration-ledger.mjs (${rules.join(", ")}); use a value without hostnames or ids (value not echoed)`,
      );
    }
  }

  return {
    help,
    stepId,
    apply: apply && !dryRun,
    dryRunOverride: apply && dryRun,
    postApply,
    confirmPlanDigest,
    operator: values.operator,
    environment: values.environment as Environment | undefined,
    preApplyDump: values.preApplyDump,
  };
}

export function usage(stepIds: readonly string[]): string {
  return `Usage:
  ops-run <step> [--dry-run] [--environment <preview|production>] [--pre-apply-dump <evidence key>]
  ops-run <step> --apply --operator <name> --environment <preview|production>
                 --confirm-plan-digest <plan_digest> [--pre-apply-dump <evidence key>]
  ops-run <check> [--environment <preview|production>] [--post-apply]

Steps: ${stepIds.join(", ") || "(none registered)"}

A dry-run is the default and sends read commands only; --dry-run beats --apply.
Apply recomputes the plan from live state and refuses unless --confirm-plan-digest
matches it and a scheduled restore-drill PASS no older than 7 days exists (G4).
The digest binds --environment and --pre-apply-dump, so pass the same values on
the dry-run whose digest you confirm. A read-only check (oplog-window) has no
--apply: it prints its report and PASS or FAIL, and sends read commands only.
By default oplog-window is the weekly G5 record and needs both its config and
window verdicts; --post-apply, straight after oplog-retention, needs config only.

Environment:
  OPS_RUN_MONGO_URI   connection string with an explicit /<database>; never pass it as an argument
  OPS_RUN_IMAGE_SHA   the image build, bound into the digest (default: local)
  OPS_RUN_PRE_APPLY_DUMP_PREFIX           absolute private directory for field-only pre-apply dumps
  OPS_RUN_PRE_APPLY_DUMP_RETENTION_DAYS   days a dump is kept, 1 to 60, bound into the digest
                      Set both or neither; without them an irreversible step refuses to apply.
  OPS_RUN_G4_SOURCE   depot, github or bucket; unset, empty or unconfigured fails closed (exit 4)
                      Companion variables depend on the selector; see apps/ops-run/README.md

Exit codes: 0 ok, 1 unexpected error, 2 usage or target error, 3 plan digest mismatch,
4 G4 refused, 5 verify failed after apply, 6 check FAIL (nothing written).
`;
}
