/**
 * Shared contracts between the ops-run CLI and its steps.
 *
 * A step never holds a MongoClient. It receives an `OpsDb` whose only method
 * is `command`, and the CLI hands it the guarded wrapper from `commands.ts`,
 * so the read and write allowlists are enforced in one place for every step.
 */

/** The environments a Gate-2 apply is ledgered against (`--environment`). */
export type Environment = "preview" | "production";

/**
 * A non-system database by name, as `listDatabases` returned it, for the
 * read-only `images-coverage` check. Build one with `listedDatabase()` in
 * `commands.ts`, which validates the name; the guard allows exactly one
 * command on it, `listCollectionsRead()`, and nothing else in any phase.
 */
export type ListedDatabase = `listed:${string}`;

/**
 * `target` is the explicit database in OPS_RUN_MONGO_URI; `admin` is the admin
 * database. `local` and `config` are the server's own databases, where the
 * guard allows only fixed reads, matched byte for byte: the timestamp-only
 * reads of the oplog-window check and the sizes-only `$collStats` of
 * `local.oplog.rs` for preimage-storage. `listed:<name>` is any other
 * non-system database, read only by `images-coverage`.
 */
export type DatabaseName = "target" | "admin" | "local" | "config" | ListedDatabase;

/**
 * One part of an irreversible step's field-only pre-apply dump (#3027): the
 * documents the step changes and the fields it removes. ops-run dumps `_id`
 * plus `fields` of every document `filter` matches, before the first write
 * (src/pre-apply-dump.ts). The registry refuses a malformed part.
 */
export interface PreApplyDumpPart {
  /** Lower-case kebab, at most 32 characters, unique within the step; the file is `<name>.bson.gz`. */
  readonly name: string;
  /** A plain, non-system collection in the target database. */
  readonly ns: string;
  /** Plain JSON, hashed into the plan digest; normally the step's own update filter. */
  readonly filter: Record<string, unknown>;
  /** Top-level field names, never `_id`. Empty records `_id` only, which says which documents the step touched. */
  readonly fields: readonly string[];
}

/** A raw MongoDB command document. Its first key is the command name. */
export type CommandDocument = Record<string, unknown>;

/** The server reply to a command, as the driver returns it. Steps narrow it themselves. */
export type CommandReply = Record<string, unknown>;

export interface OpsDb {
  command(database: DatabaseName, doc: CommandDocument): Promise<CommandReply>;
}

/** What `connect` returns: an `OpsDb` the CLI closes when the run ends. */
export interface OpsConnection extends OpsDb {
  close(): Promise<void>;
}

/**
 * Value-free numbers for the ledger draft, for example
 * `{ collections_to_enable: 3 }`. Keys are lower snake case and values are
 * non-negative integers; `ledger-draft.ts` refuses anything else.
 */
export type Counts = Record<string, number>;

/** `reasons` name what failed (collection names, counts), never document values. */
export interface VerifyResult {
  ok: boolean;
  reasons: string[];
}

export interface StepContext {
  readonly db: OpsDb;
  /** The database name from OPS_RUN_MONGO_URI, for building `<db>.<collection>` names. */
  readonly database: string;
  readonly mode: "dry-run" | "apply";
}

/**
 * One Gate-2 database step.
 *
 * `plan` and `verify` may send read commands only; the guard refuses
 * anything else outside the apply phase. The plan must be plain JSON
 * (objects, arrays, strings, finite numbers, booleans, null) in a stable
 * order, because it is printed for the operator and hashed into the plan
 * digest; the digest refuses anything else rather than guessing. A re-plan
 * after a successful apply must be empty, because the CLI derives the
 * ledger's post counts from it.
 */
export interface Step<P = unknown> {
  /** Lower-case kebab id, for example `images-on`. */
  readonly id: string;
  /** Bump on any behaviour change, so an old digest cannot confirm new code. */
  readonly version: number;
  /** One line for the plan report. */
  readonly summary: string;
  /**
   * When true, apply requires `--pre-apply-dump <evidence key>`, and the key
   * is bound into the digest inputs. Set it for every irreversible step.
   */
  readonly requiresPreApplyDump?: boolean;
  /**
   * The fields this step destroys, which ops-run dumps under the
   * `--pre-apply-dump` key before apply. Only with `requiresPreApplyDump`.
   * The parts and the configured retention are bound into the digest, and
   * apply refuses without a configured dump location.
   */
  readonly preApplyDump?: readonly PreApplyDumpPart[];
  /**
   * For each `preApplyDump` part, by name, the `appliedCounts` key that
   * reports how many of that part's documents the apply changed. Required
   * with `preApplyDump` and allowed only with it. After apply, main() fails
   * verify when that count exceeds the documents the dump holds for the
   * part: the apply then changed a document the dump does not hold, so the
   * dump is not a complete rollback.
   */
  readonly preApplyDumpCoverage?: Readonly<Record<string, string>>;
  /**
   * Declarative inputs the plan depends on (for example a manifest), hashed
   * into `inputs_sha256` so a changed manifest invalidates an old digest even
   * when the live state did not move.
   */
  readonly inputs?: unknown;
  plan(ctx: StepContext): Promise<P>;
  apply(ctx: StepContext, plan: P): Promise<void>;
  verify(ctx: StepContext, plan: P): Promise<VerifyResult>;
  counts(plan: P): Counts;
  /**
   * Value-free numbers the apply itself reported for this plan (for example
   * the documents an update matched), added to the ledger's post counts after
   * a verified apply. Keys must differ from the ones `counts` returns.
   */
  appliedCounts?(plan: P): Counts;
  /**
   * Value-free facts the apply witnessed that are not counts and that the
   * operator needs next: for sync-barrier, the barrier's `_id` and the
   * insert's `operationTime`, which the bridge's barrier wait takes. main()
   * prints each as `applied: <key> <value>` once verify passes, never before.
   * Keys are lower snake case. A value must be short, printable and pass the
   * ledger checker's value rules, or the run fails instead of printing it.
   */
  appliedFacts?(plan: P): Readonly<Record<string, string>>;
  /**
   * For a step whose apply arms deletions the server carries out later (a
   * TTL stamp): how many documents are past their deadline and still in the
   * collection, read so the count reaches zero only once those deletions are
   * done. After apply, main() polls it, with a bound, before it takes
   * `applied_at`, so the archive rule never accepts an archive taken while
   * the server was still deleting what the apply expired. Read commands only;
   * it must return a whole number and never a document value.
   */
  pendingDeletions?(ctx: StepContext, plan: P): Promise<number>;
}

/** What main() hands a check's `plan`. */
export interface CheckContext extends StepContext {
  /**
   * `--post-apply`: the run straight after the change the check judges, rather
   * than the steady-state record. Only a check with `acceptsPostApply` ever
   * receives true; main() refuses the flag for anything else.
   */
  readonly postApply: boolean;
}

/** A check's verdict. `notes` qualify a verdict without changing it, and are printed on PASS and FAIL alike. */
export interface CheckVerdict extends VerifyResult {
  notes: string[];
}

/**
 * A read-only check, such as the G5 `oplog-window` (#3013). It has no apply
 * phase, so the guard never leaves the read phase for it and main() refuses
 * `--apply` before connecting. `plan` reads live state into a report, which
 * is plain JSON printed and digested exactly like a step's plan; `evaluate`
 * decides PASS or FAIL from that report alone, so the printed report is the
 * whole evidence for the verdict. A FAIL exits 6.
 */
export interface CheckStep<R = unknown> {
  readonly kind: "check";
  /** Lower-case kebab id, for example `oplog-window`. */
  readonly id: string;
  /** Bump on any behaviour change, so an old digest cannot stand for new code. */
  readonly version: number;
  /** One line for the report, naming the targets. */
  readonly summary: string;
  readonly inputs?: unknown;
  /**
   * True when the check has a `--post-apply` mode. Its `plan` must record the
   * mode in the report, so the digest and the printed evidence carry it.
   */
  readonly acceptsPostApply?: boolean;
  plan(ctx: CheckContext): Promise<R>;
  /** `reasons` name each target that is not met, with the numbers only. */
  evaluate(report: R): CheckVerdict;
  counts(report: R): Counts;
}

/** What the registry holds: a step that changes the target, or a read-only check. */
export type RegisteredStep = Step | CheckStep;
