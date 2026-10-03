/**
 * ops-run: plan → digest → print, or plan → recompute → confirm → G4 →
 * apply → verify → draft ledger entry. A read-only check (#3013) is
 * plan → digest → print → evaluate, and has no apply at all.
 *
 * Everything the run touches is injected through `Deps`, so tests drive it
 * in-process with a recording fake database and a fake G4 source. The real
 * connector and the fail-closed G4 adapter are wired only in bin/ops-run.ts;
 * no ops-run flag or variable selects another implementation (bin refuses to
 * start under NODE_OPTIONS or node flags, which could preload one).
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
import { formatCounts, ledgerDraftProblems, renderLedgerDraft, type LedgerDraftInput } from "./ledger-draft.ts";
import { TargetError, appNameFor, parseTarget, type Target } from "./target.ts";
import type { CheckContext, CheckStep, Environment, OpsConnection, RegisteredStep, Step, StepContext } from "./types.ts";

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
}

const STEP_FUNCTIONS = ["plan", "apply", "verify", "counts"] as const;
const CHECK_FUNCTIONS = ["plan", "evaluate", "counts"] as const;
/** Fields that would give a check a write path or an irreversible flag. */
const CHECK_FORBIDDEN = ["apply", "verify", "appliedCounts", "requiresPreApplyDump"] as const;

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
    byId.set(step.id, step);
  }
  const ids = Object.freeze([...byId.keys()].sort());
  return Object.freeze({ ids, get: (id: string) => byId.get(id) });
}

const ERROR_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;

/** A value-free label for any thrown value: our own refusals in full, anything else by name and server code name only. */
function errorLabel(error: unknown): string {
  if (error instanceof CommandRefusedError) return error.message;
  if (!(error instanceof Error)) return "a non-Error value was thrown";
  const name = ERROR_NAME.test(error.name) ? error.name : "Error";
  const codeName = (error as { codeName?: unknown }).codeName;
  return typeof codeName === "string" && ERROR_NAME.test(codeName) ? `${name} (${codeName})` : name;
}

interface ApplyArgs {
  operator: string;
  environment: Environment;
}

/** Apply-only flags, checked before connecting so a refusal never touches the target. */
function applyArgs(options: CliOptions, step: Step): ApplyArgs | string {
  if (options.confirmPlanDigest === undefined) {
    return "--confirm-plan-digest is required. Run without --apply to print the plan and its plan_digest.";
  }
  if (options.operator === undefined) return "--operator <name> is required";
  if (options.environment === undefined) return `--environment <${ENVIRONMENTS.join("|")}> is required`;
  if (step.requiresPreApplyDump === true && options.preApplyDump === undefined) {
    return `--pre-apply-dump <evidence key> is required: ${step.id} is irreversible and the dump is its only rollback.`;
  }
  return { operator: options.operator, environment: options.environment };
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
    const checked = applyArgs(options, step);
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
  try {
    const plan = isCheck(step)
      ? await step.plan({ ...ctx, postApply: options.postApply } satisfies CheckContext)
      : await step.plan(ctx);
    phase = "G4 read";
    const g4 = await evaluateG4(deps.g4, deps.now());
    phase = "digest";
    const preApplyDump = options.preApplyDump ?? null;
    // Apply always has --environment (applyArgs), so a dry-run digest can
    // confirm an apply only when the dry-run named the same environment.
    const environment = options.environment ?? null;
    const digest = computePlanDigest({
      step: step.id,
      step_version: step.version,
      target: target.fingerprint,
      image_sha: imageSha,
      inputs_sha256: computeInputsSha256(step.inputs ?? null, preApplyDump),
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
      if (missing.length > 0) {
        out(`To apply: re-run this dry-run with ${missing.join(" ")} to get the digest to confirm.`);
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
    // from the planned values now, while refusing still costs nothing.
    const draft: Omit<LedgerDraftInput, "postCounts"> = {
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
    const problems = ledgerDraftProblems({ ...draft, postCounts: preCounts });
    if (problems.length > 0) {
      err(`ops-run: Refusing to apply: the ledger draft for this run would be rejected (${problems.join("; ")}). Nothing was written.`);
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
    if (!verdict.ok) {
      err(`ops-run: verify FAILED after apply: ${verdict.reasons.map((reason) => reason.replace(/\.$/, "")).join("; ") || "the step gave no reason"}.`);
      err("ops-run: the target was changed; record this run in the ledger as FAIL.");
      return EXIT.VERIFY_FAILED;
    }
    out("verify: PASS");

    // Post counts come from a fresh plan, which is empty after a correct
    // apply, plus what the apply itself reported (the purge's documents_purged).
    phase = "re-plan";
    const postCounts = { ...step.counts(await step.plan(ctx)), ...step.appliedCounts?.(plan) };
    out("ledger draft (save under docs/migration/ledger/entries/, fill the founder fields, then sign):");
    deps.stdout.write(renderLedgerDraft({ ...draft, postCounts }));
    return EXIT.OK;
  } catch (error) {
    if (phase === "apply" || phase === "verify" || phase === "re-plan") {
      err(
        `ops-run: ${phase} failed after ${guard.sent.writes} write commands: ${errorLabel(error)}. ` +
          "The target may be partly changed: re-run the dry-run to see what remains, and record this run in the ledger as FAIL.",
      );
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
