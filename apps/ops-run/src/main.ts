/**
 * ops-run: plan → digest → print, or plan → recompute → confirm → G4 →
 * pre-apply dump (a step that declares one, #3027) → apply → verify →
 * applied facts (a step that reports them, such as the sync barrier's _id
 * and operationTime) → wait for pending deletions (a step whose apply arms
 * them) → draft ledger entry with `applied_at`. A run that changed the
 * target and then failed prints the `applied_at` its FAIL entry needs, or
 * says why it is withheld. A read-only check (#3013) is plan → digest →
 * print → evaluate, and has no apply at all.
 *
 * Everything the run touches is injected through `Deps`, so tests drive it
 * in-process with a recording fake database and a fake G4 source. The real
 * connector and the G4 adapter (selected in bin from OPS_RUN_G4_SOURCE;
 * default unconfigured, fail-closed) are wired only in bin/ops-run.ts; no
 * ops-run flag selects a source (bin refuses to start under NODE_OPTIONS or
 * node flags, which could preload one).
 *
 * Output is value-free by construction: step ids, collection names, counts,
 * digests and error names. Never a document value, a URI or an error
 * message from the driver, which can quote document values (E11000 does).
 */
import { ENVIRONMENTS, IMAGE_SHA_PATTERN, STEP_ID_PATTERN, UsageError, parseArgs, usage, type CliOptions } from "./cli.ts";
import { CommandRefusedError, createCommandGuard } from "./commands.ts";
import {
  DigestConfirmationError,
  assertDigestConfirmed,
  computeInputsSha256,
  computePlanDigest,
  prettyJson,
} from "./digest.ts";
import { describeG4, evaluateG4, type DrillEvidenceSource } from "./g4.ts";
import { formatAppliedAt, formatCounts, ledgerDraftProblems, renderLedgerDraft, type LedgerDraftInput } from "./ledger-draft.ts";
import { ledgerValueViolations } from "./ledger-rules.ts";
import {
  PRE_APPLY_DUMP_PREFIX_ENV,
  PRE_APPLY_DUMP_RETENTION_ENV,
  PreApplyDumpError,
  deleteByDate,
  describePreApplyDumpParts,
  preApplyDumpPartsProblem,
  takePreApplyDump,
  type PreApplyDumpMetadata,
  type PreApplyDumpSink,
} from "./pre-apply-dump.ts";
import { TargetError, appNameFor, parseTarget, type Target } from "./target.ts";
import type { CheckContext, CheckStep, Environment, OpsConnection, PreApplyDumpPart, RegisteredStep, Step, StepContext } from "./types.ts";

export const EXIT = {
  OK: 0,
  UNEXPECTED: 1,
  USAGE: 2,
  DIGEST_MISMATCH: 3,
  G4_REFUSED: 4,
  VERIFY_FAILED: 5,
  /** A read-only check ran and a target is not met. Nothing was written. */
  CHECK_FAILED: 6,
} as const;

export interface Writer {
  write(chunk: string): unknown;
}

export interface StepRegistry {
  /** Sorted. */
  readonly ids: readonly string[];
  get(id: string): RegisteredStep | undefined;
}

/**
 * Where a step's field-only pre-apply dump goes and how long it is kept,
 * from OPS_RUN_PRE_APPLY_DUMP_PREFIX and OPS_RUN_PRE_APPLY_DUMP_RETENTION_DAYS
 * (bin/ops-run.ts). Absent when neither is set: a step that declares a dump
 * then refuses to apply, as apply fails closed without G4 evidence.
 */
export interface PreApplyDumpDeps {
  readonly sink: PreApplyDumpSink;
  /** 1 to 60; bound into the digest, so a confirmed digest fixes the deletion window. */
  readonly retentionDays: number;
}

/**
 * How long ops-run waits, after apply, for the server to carry out the
 * deletions a step armed (`Step.pendingDeletions`) before it takes
 * `applied_at`. Past the bound, `applied_at` is withheld and the run exits 5.
 */
export interface PendingDeletionWait {
  /** The bound, in milliseconds; at least 1. */
  readonly timeoutMs: number;
  /** The pause between two reads, in milliseconds; at least 1. */
  readonly intervalMs: number;
  sleep(ms: number): Promise<void>;
}

/**
 * The server's TTL monitor runs every 60 s by default, and a large backlog
 * can take several passes, so ops-run waits up to 15 minutes, reading every
 * 5 s.
 */
const DEFAULT_PENDING_DELETION_WAIT: PendingDeletionWait = {
  timeoutMs: 15 * 60_000,
  intervalMs: 5_000,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export interface Deps {
  connect(target: Target, appName: string): Promise<OpsConnection>;
  g4: DrillEvidenceSource;
  now(): Date;
  /** Read for OPS_RUN_MONGO_URI and OPS_RUN_IMAGE_SHA only. */
  env: Readonly<Record<string, string | undefined>>;
  steps: StepRegistry;
  stdout: Writer;
  stderr: Writer;
  /** Reserved for the S6 role steps, which read passwords from stdin and never from argv. */
  stdin: NodeJS.ReadableStream;
  /** Optional so a run without a dump location still type-checks; see PreApplyDumpDeps. */
  preApplyDump?: PreApplyDumpDeps;
  /** Tests inject a fake clock's wait; bin/ops-run.ts leaves it to the 15-minute default. */
  pendingDeletionWait?: PendingDeletionWait;
}

const STEP_FUNCTIONS = ["plan", "apply", "verify", "counts"] as const;
const CHECK_FUNCTIONS = ["plan", "evaluate", "counts"] as const;
/** Fields that would give a check a write path, an irreversible flag, a dump of values or a wait for deletions. */
const CHECK_FORBIDDEN = [
  "apply",
  "verify",
  "appliedCounts",
  "appliedFacts",
  "requiresPreApplyDump",
  "preApplyDump",
  "preApplyDumpCoverage",
  "pendingDeletions",
] as const;
/** The shape of a ledger count key, as `formatCounts` requires. */
const COUNT_KEY = /^[a-z][a-z0-9_]{0,63}$/;
/**
 * The shape of an applied fact's value, such as a barrier id or
 * `Timestamp(t, i)`: one short line with no `@`, `/`, quote or `$`, so an
 * email, a URI or a JSON fragment cannot pass for one.
 */
const FACT_VALUE = /^[A-Za-z0-9][A-Za-z0-9 ,.:()_-]{0,127}$/;

function isCheck(step: RegisteredStep): step is CheckStep {
  return (step as { kind?: unknown }).kind === "check";
}

/** A check must have no apply path at all, so main() can never move the guard into the apply phase for it. */
function checkProblems(check: CheckStep): string | null {
  for (const name of CHECK_FUNCTIONS) {
    if (typeof check[name] !== "function") return `${name} must be a function`;
  }
  const fields = check as unknown as Record<string, unknown>;
  for (const name of CHECK_FORBIDDEN) {
    if (fields[name] !== undefined) return `is a read-only check and must not define ${name}`;
  }
  if (check.acceptsPostApply !== undefined && typeof check.acceptsPostApply !== "boolean") {
    return "acceptsPostApply must be a boolean when present";
  }
  return null;
}

/**
 * Why a dump step's `preApplyDumpCoverage` is unusable, or null. It must map
 * every declared part, and nothing else, to a count key, and the step must
 * report those counts through `appliedCounts`.
 */
function coverageProblem(step: Step): string | null {
  if (typeof step.appliedCounts !== "function") return "declares preApplyDump, so appliedCounts must be a function (preApplyDumpCoverage reads it)";
  const coverage = step.preApplyDumpCoverage as unknown;
  if (coverage === null || typeof coverage !== "object" || Array.isArray(coverage)) {
    return "declares preApplyDump, so preApplyDumpCoverage must map each part to an appliedCounts key";
  }
  const parts = (step.preApplyDump ?? []).map((part) => part.name).sort();
  const mapped = Object.keys(coverage).sort();
  if (mapped.join(",") !== parts.join(",")) return "preApplyDumpCoverage must name every dump part, and only those";
  if (!Object.values(coverage).every((key) => typeof key === "string" && COUNT_KEY.test(key))) {
    return "preApplyDumpCoverage values must be lower snake case appliedCounts keys";
  }
  return null;
}

/**
 * Value-free reasons the dump does not cover what the apply changed: for each
 * part, the step's applied count against the documents the dump holds. Part
 * names and count keys are registry-checked, so printing them is safe.
 */
function dumpCoverageProblems(step: Step, plan: unknown, metadata: PreApplyDumpMetadata): string[] {
  const applied = step.appliedCounts?.(plan) ?? {};
  const coverage = step.preApplyDumpCoverage ?? {};
  return metadata.parts.flatMap((part) => {
    const key = coverage[part.name];
    const changed = key === undefined ? undefined : applied[key];
    if (typeof changed !== "number" || !Number.isSafeInteger(changed) || changed < 0) {
      return [`pre-apply dump part ${part.name}: the step reported no usable applied count for it.`];
    }
    return changed > part.documents
      ? [`pre-apply dump part ${part.name}: the apply changed ${changed} documents but the dump holds ${part.documents}, so the dump is not a complete rollback.`]
      : [];
  });
}

/** `pre_apply_dump_documents_<part>`, with the kebab part name in snake case, for the ledger's post counts. */
function dumpedCountKey(part: string): string {
  return `pre_apply_dump_documents_${part.replaceAll("-", "_")}`;
}

export function createRegistry(steps: readonly RegisteredStep[]): StepRegistry {
  const byId = new Map<string, RegisteredStep>();
  for (const step of steps) {
    if (typeof step.id !== "string" || !STEP_ID_PATTERN.test(step.id)) {
      throw new Error("step registry: a step id must be lower-case kebab, at most 48 characters");
    }
    if (byId.has(step.id)) throw new Error(`step registry: duplicate step id ${step.id}`);
    if (!Number.isSafeInteger(step.version) || step.version < 1) {
      throw new Error(`step registry: ${step.id} version must be a positive integer`);
    }
    if (typeof step.summary !== "string" || step.summary.trim() === "") {
      throw new Error(`step registry: ${step.id} needs a summary`);
    }
    if (isCheck(step)) {
      const problem = checkProblems(step);
      if (problem !== null) throw new Error(`step registry: ${step.id} ${problem}`);
      byId.set(step.id, step);
      continue;
    }
    if ((step as { kind?: unknown }).kind !== undefined) {
      throw new Error(`step registry: ${step.id} kind must be "check" or absent`);
    }
    for (const name of STEP_FUNCTIONS) {
      if (typeof step[name] !== "function") throw new Error(`step registry: ${step.id} ${name} must be a function`);
    }
    if (step.appliedCounts !== undefined && typeof step.appliedCounts !== "function") {
      throw new Error(`step registry: ${step.id} appliedCounts must be a function when present`);
    }
    if (step.pendingDeletions !== undefined && typeof step.pendingDeletions !== "function") {
      throw new Error(`step registry: ${step.id} pendingDeletions must be a function when present`);
    }
    if (step.appliedFacts !== undefined && typeof step.appliedFacts !== "function") {
      throw new Error(`step registry: ${step.id} appliedFacts must be a function when present`);
    }
    // A dump spec belongs to an irreversible step only. The reverse is allowed:
    // requiresPreApplyDump alone binds a key without taking a dump, and a test
    // pins that every irreversible step in the real registry declares one.
    if (step.preApplyDump !== undefined) {
      if (step.requiresPreApplyDump !== true) {
        throw new Error(`step registry: ${step.id} declares preApplyDump, so requiresPreApplyDump must be true`);
      }
      const problem = preApplyDumpPartsProblem(step.preApplyDump);
      if (problem !== null) throw new Error(`step registry: ${step.id} preApplyDump ${problem}`);
      const coverage = coverageProblem(step);
      if (coverage !== null) throw new Error(`step registry: ${step.id} ${coverage}`);
    } else if (step.preApplyDumpCoverage !== undefined) {
      throw new Error(`step registry: ${step.id} declares preApplyDumpCoverage without preApplyDump`);
    }
    byId.set(step.id, step);
  }
  const ids = Object.freeze([...byId.keys()].sort());
  return Object.freeze({ ids, get: (id: string) => byId.get(id) });
}

const ERROR_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;

/** A step's `pendingDeletions` answered something other than a whole number of documents. Its message is fixed. */
class PendingDeletionsError extends Error {
  constructor() {
    super("the step's pending deletion count is not a whole number of documents");
    this.name = "PendingDeletionsError";
  }
}

/** A step's `appliedFacts` answered a key or value main() will not print. Its message is fixed and never quotes the fact. */
class AppliedFactsError extends Error {
  constructor() {
    super("the step reported an applied fact that is not a lower snake case key with a short, value-free value");
    this.name = "AppliedFactsError";
  }
}

/** A value-free label for any thrown value: our own refusals in full, anything else by name and server code name only. */
function errorLabel(error: unknown): string {
  if (error instanceof CommandRefusedError) return error.message;
  // Its messages are fixed strings naming a rule, a part or an errno code.
  if (error instanceof PreApplyDumpError) return `${error.name} (${error.code}): ${error.message}`;
  if (error instanceof PendingDeletionsError) return `${error.name}: ${error.message}`;
  if (error instanceof AppliedFactsError) return `${error.name}: ${error.message}`;
  if (!(error instanceof Error)) return "a non-Error value was thrown";
  const name = ERROR_NAME.test(error.name) ? error.name : "Error";
  const codeName = (error as { codeName?: unknown }).codeName;
  return typeof codeName === "string" && ERROR_NAME.test(codeName) ? `${name} (${codeName})` : name;
}

interface ApplyArgs {
  operator: string;
  environment: Environment;
}

/** Apply-only flags and the dump location, checked before connecting so a refusal never touches the target. */
function applyArgs(options: CliOptions, step: Step, deps: Deps): ApplyArgs | string {
  if (options.confirmPlanDigest === undefined) {
    return "--confirm-plan-digest is required. Run without --apply to print the plan and its plan_digest.";
  }
  if (options.operator === undefined) return "--operator <name> is required";
  if (options.environment === undefined) return `--environment <${ENVIRONMENTS.join("|")}> is required`;
  if (step.requiresPreApplyDump === true && options.preApplyDump === undefined) {
    return `--pre-apply-dump <evidence key> is required: ${step.id} is irreversible and the dump is its only rollback.`;
  }
  if (step.preApplyDump !== undefined && deps.preApplyDump === undefined) {
    return (
      `${step.id} takes a field-only pre-apply dump and no dump location is configured ` +
      `(set ${PRE_APPLY_DUMP_PREFIX_ENV} and ${PRE_APPLY_DUMP_RETENTION_ENV}).`
    );
  }
  return { operator: options.operator, environment: options.environment };
}

/**
 * The `applied: <key> <value>` lines of a step's `appliedFacts`, every one
 * checked before any is printed. Throws AppliedFactsError for a key that is
 * not lower snake case or a value outside FACT_VALUE or the ledger
 * checker's value rules (a 24-hex id, an internal hostname).
 */
function appliedFactLines(step: Step, plan: unknown): string[] {
  if (step.appliedFacts === undefined) return [];
  const facts: unknown = step.appliedFacts(plan);
  if (facts === null || typeof facts !== "object" || Array.isArray(facts)) throw new AppliedFactsError();
  return Object.entries(facts).map(([key, value]: [string, unknown]) => {
    if (!COUNT_KEY.test(key) || typeof value !== "string" || !FACT_VALUE.test(value) || ledgerValueViolations(value).length > 0) {
      throw new AppliedFactsError();
    }
    return `applied: ${key} ${value}`;
  });
}

/** How many deletions a step armed were still pending when the wait ended (zero when done), and how long it waited. */
interface DeletionWait {
  left: number;
  waitedMs: number;
}

/** Printed whenever applied_at is withheld, so the operator knows what the ledger entry needs instead. */
const WITHHELD_ADVICE =
  "Leave applied_at out of this run's FAIL ledger entry, so the archive rule refuses every archive (LEDGER_APPLY_TIME_MISSING), " +
  "until a later run of this step prints an applied_at, which it takes after these deletions; then record that time in this entry too.";

function seconds(ms: number): number {
  return Math.round(ms / 1000);
}

function pendingText(wait: DeletionWait): string {
  return `${wait.left} documents past their deadline still await deletion after ${seconds(wait.waitedMs)} s`;
}

/**
 * Polls `step.pendingDeletions` until it reads zero or the bound passes. A
 * step without it has nothing to wait for. Elapsed time is the larger of the
 * clock and the pauses taken, so the bound holds even if the clock stalls.
 * Throws PendingDeletionsError on a count that is not a whole number, and
 * rethrows a read error for the caller to label by name.
 */
async function awaitPendingDeletions(
  step: Step,
  ctx: StepContext,
  plan: unknown,
  deps: Deps,
  out: (line: string) => void,
): Promise<DeletionWait> {
  if (step.pendingDeletions === undefined) return { left: 0, waitedMs: 0 };
  const wait = deps.pendingDeletionWait ?? DEFAULT_PENDING_DELETION_WAIT;
  if (!Number.isSafeInteger(wait.timeoutMs) || wait.timeoutMs < 1 || !Number.isSafeInteger(wait.intervalMs) || wait.intervalMs < 1) {
    throw new TypeError("pendingDeletionWait needs a whole timeoutMs and intervalMs of at least 1");
  }
  const read = async (): Promise<number> => {
    const n = await step.pendingDeletions!(ctx, plan);
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) throw new PendingDeletionsError();
    return n;
  };
  const started = deps.now().getTime();
  let slept = 0;
  let left = await read();
  if (left > 0) {
    out(
      `pending deletions: ${left} documents are past their deadline; waiting up to ${seconds(wait.timeoutMs)} s ` +
        "for the server to delete them before taking applied_at.",
    );
  }
  for (;;) {
    const waitedMs = Math.max(deps.now().getTime() - started, slept);
    if (left === 0) {
      out(`pending deletions: none left after ${seconds(waitedMs)} s.`);
      return { left, waitedMs };
    }
    if (waitedMs >= wait.timeoutMs) return { left, waitedMs };
    const pause = Math.min(wait.intervalMs, wait.timeoutMs - waitedMs);
    await wait.sleep(pause);
    slept += pause;
    left = await read();
  }
}

/**
 * For a run that changed the target and failed: the `applied_at` its FAIL
 * ledger entry needs, which the archive rule reads, or why it is withheld.
 * When the step armed deletions, the time is taken only after they are done.
 */
async function reportFailAppliedAt(
  step: Step,
  ctx: StepContext,
  plan: unknown,
  deps: Deps,
  deletionsDone: boolean,
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<void> {
  if (!deletionsDone) {
    let wait: DeletionWait;
    try {
      wait = await awaitPendingDeletions(step, ctx, plan, deps, out);
    } catch (error) {
      err(`ops-run: applied_at withheld: reading the pending deletions failed (${errorLabel(error)}). ${WITHHELD_ADVICE}`);
      return;
    }
    if (wait.left > 0) {
      err(`ops-run: applied_at withheld: ${pendingText(wait)}. ${WITHHELD_ADVICE}`);
      return;
    }
  }
  err(`ops-run: applied_at: ${formatAppliedAt(deps.now())} (record it in this run's FAIL ledger entry; the archive rule reads it).`);
}

export async function main(argv: readonly string[], deps: Deps): Promise<number> {
  const out = (line: string) => deps.stdout.write(`${line}\n`);
  const err = (line: string) => deps.stderr.write(`${line}\n`);

  let options: CliOptions;
  try {
    options = parseArgs(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    err(`ops-run: ${error.message}`);
    err("Run ops-run --help for usage.");
    return EXIT.USAGE;
  }
  if (options.help || options.stepId === null) {
    deps.stdout.write(usage(deps.steps.ids));
    return EXIT.OK;
  }

  const step = deps.steps.get(options.stepId);
  if (step === undefined) {
    // The id matched STEP_ID_PATTERN during parsing, so echoing it is safe.
    err(`ops-run: unknown step ${options.stepId}. Known steps: ${deps.steps.ids.join(", ")}.`);
    return EXIT.USAGE;
  }

  // Before --apply and before connecting: the flag only changes what a check
  // judges, so it must never be silently ignored by a step or another check.
  if (options.postApply && !(isCheck(step) && step.acceptsPostApply === true)) {
    err(`ops-run: --post-apply applies only to a read-only check that accepts it; ${step.id} does not.`);
    return EXIT.USAGE;
  }
  if (options.dryRunOverride) err("ops-run: --dry-run overrides --apply; nothing will be written.");
  let apply: ApplyArgs | null = null;
  if (options.apply) {
    if (isCheck(step)) {
      err(`ops-run: Refusing to apply: ${step.id} is a read-only check and has no apply. Run it without --apply.`);
      return EXIT.USAGE;
    }
    const checked = applyArgs(options, step, deps);
    if (typeof checked === "string") {
      err(`ops-run: Refusing to apply: ${checked}`);
      return EXIT.USAGE;
    }
    apply = checked;
  }

  const imageSha = deps.env.OPS_RUN_IMAGE_SHA ?? "local";
  if (!IMAGE_SHA_PATTERN.test(imageSha)) {
    err("ops-run: OPS_RUN_IMAGE_SHA must be local, a 40-hex commit or sha256:<64 hex> (value not echoed).");
    return EXIT.USAGE;
  }

  let target: Target;
  let appName: string;
  try {
    target = parseTarget(deps.env.OPS_RUN_MONGO_URI);
    appName = appNameFor(step.id, options.operator ?? null);
  } catch (error) {
    if (!(error instanceof TargetError)) throw error;
    err(`ops-run: ${error.message}`);
    return EXIT.USAGE;
  }

  let connection: OpsConnection;
  try {
    connection = await deps.connect(target, appName);
  } catch (error) {
    err(`ops-run: could not connect to ${target.fingerprint}: ${errorLabel(error)}`);
    return EXIT.UNEXPECTED;
  }

  const guard = createCommandGuard(connection);
  const ctx: StepContext = { db: guard.db, database: target.database, mode: apply === null ? "dry-run" : "apply" };
  let phase = "plan";
  // Hoisted so a failure after the first write can still wait for the
  // deletions the step armed before it prints applied_at.
  let plan: unknown = null;
  let deletionsDone = false;
  try {
    plan = isCheck(step)
      ? await step.plan({ ...ctx, postApply: options.postApply } satisfies CheckContext)
      : await step.plan(ctx);
    phase = "G4 read";
    const g4 = await evaluateG4(deps.g4, deps.now());
    phase = "digest";
    const preApplyDump = options.preApplyDump ?? null;
    // Apply always has --environment (applyArgs), so a dry-run digest can
    // confirm an apply only when the dry-run named the same environment.
    const environment = options.environment ?? null;
    const dumpParts: readonly PreApplyDumpPart[] | null = isCheck(step) ? null : (step.preApplyDump ?? null);
    const retentionDays = deps.preApplyDump?.retentionDays ?? null;
    // A step that takes a dump binds its parts and the deletion window too, so
    // a digest confirmed for one dump layout or retention cannot apply under
    // another. Every other step keeps the inputs hash it always had.
    const digestInputs =
      dumpParts === null
        ? (step.inputs ?? null)
        : { step: step.inputs ?? null, pre_apply_dump: { parts: dumpParts, retention_days: retentionDays } };
    const digest = computePlanDigest({
      step: step.id,
      step_version: step.version,
      target: target.fingerprint,
      image_sha: imageSha,
      inputs_sha256: computeInputsSha256(digestInputs, preApplyDump),
      g4_run_id: g4.runId,
      environment,
      plan,
    });
    const preCounts = step.counts(plan);

    out(`ops-run ${step.id} v${step.version} (${isCheck(step) ? "check" : ctx.mode})`);
    out(`summary: ${step.summary}`);
    out(`target: ${target.fingerprint}`);
    out(`image_sha: ${imageSha}`);
    out(`environment: ${environment ?? "(not given)"}`);
    if (preApplyDump !== null) out(`pre_apply_dump: ${preApplyDump}`);
    if (dumpParts !== null) {
      out(`pre_apply_dump_parts: ${describePreApplyDumpParts(dumpParts, target.database)}`);
      out(`pre_apply_dump_retention_days: ${retentionDays ?? "(not configured)"}`);
    }
    out(`g4: ${describeG4(g4)}`);
    out("plan:");
    out(prettyJson(plan));
    out(`counts: ${formatCounts(preCounts)}`);
    out(`plan_digest: ${digest}`);

    if (isCheck(step)) {
      // The guard stayed in the read phase for the whole run: a check has no
      // apply, so nothing above or here can send a write.
      phase = "check";
      const verdict = step.evaluate(plan);
      out(`check: ${verdict.ok ? "PASS" : "FAIL"}`);
      for (const note of verdict.notes) out(`check: note: ${note}`);
      for (const reason of verdict.reasons) out(`check: ${reason}`);
      out(`check: read-only; no write command was sent (${guard.sent.reads} read commands).`);
      if (verdict.ok) return EXIT.OK;
      err(`ops-run: ${step.id} check FAILED: ${verdict.reasons.join(" ") || "the check gave no reason."} Nothing was written.`);
      return EXIT.CHECK_FAILED;
    }

    if (apply === null) {
      out(`dry-run: no write command was sent (${guard.sent.reads} read commands).`);
      // Every digest input apply requires must come from this dry-run, or the
      // printed digest can never match: say what is missing instead.
      const missing: string[] = [];
      if (environment === null) missing.push(`--environment <${ENVIRONMENTS.join("|")}>`);
      if (step.requiresPreApplyDump === true && preApplyDump === null) missing.push("--pre-apply-dump <evidence key>");
      // The retention is a digest input, so the dump location must be set on this dry-run too.
      const unconfigured =
        dumpParts !== null && retentionDays === null
          ? [`the dump location configured (${PRE_APPLY_DUMP_PREFIX_ENV} and ${PRE_APPLY_DUMP_RETENTION_ENV})`]
          : [];
      if (missing.length > 0 || unconfigured.length > 0) {
        const needs = [missing.join(" "), ...unconfigured].filter((part) => part !== "").join(" and ");
        out(`To apply: re-run this dry-run with ${needs} to get the digest to confirm.`);
      } else {
        const dumpHint = preApplyDump === null ? "" : ` --pre-apply-dump ${preApplyDump}`;
        out(
          `To apply this plan: ops-run ${step.id} --apply --operator <name> --environment ${environment} --confirm-plan-digest ${digest}${dumpHint}`,
        );
      }
      return EXIT.OK;
    }

    try {
      assertDigestConfirmed(options.confirmPlanDigest, digest);
    } catch (error) {
      if (!(error instanceof DigestConfirmationError)) throw error;
      err(`ops-run: ${error.message}`);
      return error.reason === "mismatch" ? EXIT.DIGEST_MISMATCH : EXIT.USAGE;
    }
    if (g4.status !== "PASS") {
      err(`ops-run: Refusing to apply: G4 needs a scheduled restore-drill PASS no older than 7 days; found ${describeG4(g4)}.`);
      return EXIT.G4_REFUSED;
    }

    // The draft printed after apply must pass the ledger checker. Build it
    // from the planned values now, while refusing still costs nothing; the
    // times are stand-ins of the same shape, replaced after verify.
    const draft: Omit<LedgerDraftInput, "postCounts" | "appliedAt" | "preApplyDumpDeleteBy"> = {
      stepId: step.id,
      stepVersion: step.version,
      environment: apply.environment,
      planDigest: digest,
      operator: apply.operator,
      preCounts,
      runId: g4.runId,
      imageSha,
      preApplyDump,
      result: "PASS",
    };
    const checkedAt = deps.now();
    const problems = ledgerDraftProblems({
      ...draft,
      postCounts: preCounts,
      appliedAt: formatAppliedAt(checkedAt),
      preApplyDumpDeleteBy: dumpParts !== null && retentionDays !== null ? deleteByDate(checkedAt, retentionDays) : null,
    });
    if (problems.length > 0) {
      err(`ops-run: Refusing to apply: the ledger draft for this run would be rejected (${problems.join("; ")}). Nothing was written.`);
      return EXIT.USAGE;
    }

    // The dump is the only rollback of an irreversible step, so it is taken
    // after every refusal above and before the guard can send a write. A
    // failure here exits 1 with nothing written.
    let dumped: PreApplyDumpMetadata | null = null;
    if (dumpParts !== null && deps.preApplyDump !== undefined && preApplyDump !== null) {
      phase = "pre-apply dump";
      const metadata = await takePreApplyDump({
        db: guard.db,
        database: target.database,
        parts: dumpParts,
        sink: deps.preApplyDump.sink,
        key: preApplyDump,
        retentionDays: deps.preApplyDump.retentionDays,
        now: deps.now(),
        stepId: step.id,
        stepVersion: step.version,
        environment: apply.environment,
        planDigest: digest,
      });
      dumped = metadata;
      const perPart = metadata.parts.map((part) => `${part.name} ${part.documents}`).join(", ");
      out(`pre_apply_dump: wrote ${preApplyDump} (documents: ${perPart}; delete by the end of ${metadata.delete_by} UTC)`);
    } else if (dumpParts !== null) {
      // applyArgs and the registry make this unreachable; refuse rather than apply without the dump.
      err("ops-run: Refusing to apply: the pre-apply dump is not configured. Nothing was written.");
      return EXIT.USAGE;
    }

    phase = "apply";
    guard.setPhase("apply");
    try {
      await step.apply(ctx, plan);
    } finally {
      guard.setPhase("read");
    }
    out(`apply: sent ${guard.sent.writes} write commands.`);

    phase = "verify";
    const verdict = await step.verify(ctx, plan);
    // The dump is the rollback, so an apply that changed more of a part than
    // the dump holds fails verify even when the step's own checks pass.
    const reasons = [...verdict.reasons, ...(dumped === null ? [] : dumpCoverageProblems(step, plan, dumped))];
    if (!verdict.ok || reasons.length > verdict.reasons.length) {
      err(`ops-run: verify FAILED after apply: ${reasons.map((reason) => reason.replace(/\.$/, "")).join("; ") || "the step gave no reason"}.`);
      err("ops-run: the target was changed; record this run in the ledger as FAIL.");
      phase = "verify report";
      await reportFailAppliedAt(step, ctx, plan, deps, false, out, err);
      return EXIT.VERIFY_FAILED;
    }
    out("verify: PASS");

    // Facts the operator needs next that are not counts (the sync barrier's
    // _id and operationTime, for the bridge's barrier wait), only after
    // verify passed, and every one checked before any is printed.
    phase = "applied facts";
    for (const line of appliedFactLines(step, plan)) out(line);

    // A step whose apply arms deletions the server carries out later (the
    // GoGoTrack stamp arms TTL deletion) has finished only once they are
    // done: an archive taken before then still holds the rows it expired.
    phase = "pending deletions";
    const deletions = await awaitPendingDeletions(step, ctx, plan, deps, out);
    if (deletions.left > 0) {
      err(`ops-run: pending deletions FAILED after apply: ${pendingText(deletions)}.`);
      err("ops-run: the target was changed; record this run in the ledger as FAIL.");
      err(`ops-run: applied_at withheld: ${pendingText(deletions)}. ${WITHHELD_ADVICE}`);
      return EXIT.VERIFY_FAILED;
    }
    deletionsDone = true;

    // Post counts come from a fresh plan, which is empty after a correct
    // apply, plus what the apply itself reported (the purge's documents_purged).
    phase = "re-plan";
    const postCounts = {
      ...step.counts(await step.plan(ctx)),
      ...step.appliedCounts?.(plan),
      ...(dumped === null ? {} : Object.fromEntries(dumped.parts.map((part) => [dumpedCountKey(part.name), part.documents]))),
      ...(step.pendingDeletions === undefined ? {} : { documents_awaiting_deletion: deletions.left }),
    };
    out("ledger draft (save under docs/migration/ledger/entries/, fill the founder fields, then sign):");
    deps.stdout.write(
      renderLedgerDraft({
        ...draft,
        postCounts,
        // After verify and any pending deletions, so the archive rule never
        // sees an apply dated before it finished.
        appliedAt: formatAppliedAt(deps.now()),
        preApplyDumpDeleteBy: dumped?.delete_by ?? null,
      }),
    );
    return EXIT.OK;
  } catch (error) {
    if (phase === "pending deletions") {
      err(
        `ops-run: pending deletions failed after ${guard.sent.writes} write commands: ${errorLabel(error)}. ` +
          "The target was changed; record this run in the ledger as FAIL.",
      );
      err(`ops-run: applied_at withheld: reading the pending deletions failed. ${WITHHELD_ADVICE}`);
    } else if (phase === "apply" || phase === "verify" || phase === "applied facts" || phase === "re-plan") {
      // The guard counts a write before it hands it to the driver, so zero
      // means none was sent: a refusal before the first write (such as
      // sync-barrier's CollectionMissing) changed nothing, so it gets no
      // "partly changed" or FAIL-entry advice and has no apply time.
      const wrote = guard.sent.writes > 0;
      err(
        `ops-run: ${phase} failed after ${guard.sent.writes} write commands: ${errorLabel(error)}. ` +
          (wrote
            ? "The target may be partly changed: re-run the dry-run to see what remains, and record this run in the ledger as FAIL."
            : "Nothing was written, so the target is unchanged."),
      );
      if (wrote && !isCheck(step)) await reportFailAppliedAt(step, ctx, plan, deps, deletionsDone, out, err);
    } else if (phase === "verify report") {
      // reportFailAppliedAt catches its own read errors; this is a bug, so say so and withhold the time.
      err(`ops-run: reporting applied_at failed after ${guard.sent.writes} write commands: ${errorLabel(error)}.`);
      return EXIT.VERIFY_FAILED;
    } else {
      err(`ops-run: ${phase} failed before any write: ${errorLabel(error)}`);
    }
    return EXIT.UNEXPECTED;
  } finally {
    await connection.close().catch((error: unknown) => {
      err(`ops-run: closing the connection failed: ${errorLabel(error)}`);
    });
  }
}
