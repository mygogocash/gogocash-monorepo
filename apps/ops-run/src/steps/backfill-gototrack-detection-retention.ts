/**
 * #3027 S5 / #973: retrofit retention and data minimisation onto the GoGoTrack
 * detection events written before the #973 fix, as
 * `apps/api/scripts/backfill-gototrack-detection-retention.ts` does.
 *
 * Two updates, in this order:
 * 1. Redaction: `$unset` the observation fields (`package_name`, `url`,
 *    `notification_text`) on unmatched rows that still carry any of them.
 * 2. Stamp: set `expires_at` to the row's observation time plus the retention
 *    window on rows that lack it.
 *
 * Redaction runs first on purpose: stopping after it has minimised the
 * surviving rows without arming a delete.
 *
 * IRREVERSIBLE twice over. The redacted values exist nowhere else, and the
 * stamp is a deletion: a row observed more than 90 days ago is TTL-eligible as
 * soon as it is stamped, and the server's TTL monitor removes it within about
 * a minute. Apply therefore needs `--pre-apply-dump <evidence key>`, and the
 * step declares the field-only dump parts it needs in `preApplyDump`. The
 * apply has finished only once those deletions are done, so the step reports
 * the rows still past their deadline (`pendingDeletions`), and ops-run takes
 * `applied_at` only once that count reads zero.
 *
 * ops-run has no mongoose and no API schemas, so the backfill is a declarative
 * manifest (`manifests/backfill-gototrack-detection-retention.json`). The API
 * jest spec `src/migration/ops-run-retention-manifest.parity.spec.ts` pins its
 * filters, update and pipeline to the reviewed script, and the manifest is the
 * step's `inputs`, so a changed manifest invalidates an old digest.
 *
 * Observation values are never read: counts run server side, the controls are
 * checked by `$type` only, and the untouched controls are fingerprinted server
 * side after the observation fields are removed in the pipeline.
 */

import type { Counts, Step, StepContext, VerifyResult } from "../types.ts";
import manifestJson from "../../manifests/backfill-gototrack-detection-retention.json" with { type: "json" };

export interface RetentionManifest {
  /** Collection name inside the target database. */
  ns: string;
  /** The retention window in milliseconds; a whole number of days. */
  retention_ms: number;
  /** Unmatched rows that still carry an observation field, and the fields to remove. */
  redaction: { filter: Record<string, unknown>; unset: string[] };
  /** Rows without a deadline, and the pipeline update that stamps one. */
  stamp: { filter: Record<string, unknown>; pipeline: Array<Record<string, unknown>> };
}

export interface RetentionPlan {
  /** `<db>.<collection>`. */
  ns: string;
  retention_days: number;
  /** Fields the redaction removes. */
  redact_fields: string[];
  /** Documents the redaction filter matches. */
  redaction_matched: number;
  /** Documents the stamp filter matches. */
  stamp_matched: number;
  /**
   * The subset of the stamp's documents whose deadline falls before the start
   * of the current UTC day: the TTL monitor deletes them shortly after apply.
   */
  stamp_expired_by_day_start: number;
  /**
   * The subset of the stamp's documents with neither `observed_at` nor
   * `createdAt`. The stamp writes a null deadline for them, which the TTL
   * index ignores, so they are never deleted.
   */
  stamp_without_observation_time: number;
}

/**
 * One part of the field-only pre-apply dump: the documents `filter` matches in
 * collection `ns`, holding `_id` plus `fields` only. It has the same shape as
 * the dump module's part type, so this file imports nothing from it.
 */
export interface RetentionDumpPart {
  readonly name: string;
  readonly ns: string;
  readonly filter: Record<string, unknown>;
  readonly fields: readonly string[];
}

const DAY_MS = 86_400_000;

/** How the stamp derives a deadline: `observed_at`, falling back to `createdAt`. */
const OBSERVATION_TIME = { $ifNull: ["$observed_at", "$createdAt"] };

/** The only stamp pipeline the manifest may carry, for a given retention. */
function canonicalStampPipeline(retentionMs: number): Array<Record<string, unknown>> {
  return [{ $set: { expires_at: { $add: [OBSERVATION_TIME, retentionMs] } } }];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isRecord(value) && Object.keys(value).sort().join(",") === [...keys].sort().join(",");
}

/** Plain-JSON deep equality, enough for a manifest parsed from JSON. */
function sameJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => sameJson(item, b[index]));
  }
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]));
  }
  return a === b;
}

function nonEmptyFilter(value: unknown, which: string): Record<string, unknown> {
  if (!isRecord(value) || Object.keys(value).length === 0) {
    throw new Error(`The retention manifest ${which} filter must be a non-empty object.`);
  }
  return value;
}

/** Refuses any manifest but the reviewed shape, before the step can be registered. */
export function loadRetentionManifest(raw: unknown): RetentionManifest {
  if (!hasExactKeys(raw, ["ns", "retention_ms", "redaction", "stamp"])) {
    throw new Error("The retention manifest must have exactly ns, retention_ms, redaction and stamp.");
  }
  const { ns, retention_ms: retentionMs, redaction, stamp } = raw;
  if (typeof ns !== "string" || !/^[A-Za-z0-9_.-]+$/.test(ns) || ns.startsWith("system.")) {
    throw new Error("The retention manifest ns must be a plain, non-system collection name.");
  }
  if (typeof retentionMs !== "number" || !Number.isSafeInteger(retentionMs) || retentionMs <= 0 || retentionMs % DAY_MS !== 0) {
    throw new Error("The retention manifest retention_ms must be a positive whole number of days in milliseconds.");
  }
  if (!hasExactKeys(redaction, ["filter", "unset"])) {
    throw new Error("The retention manifest redaction must have exactly filter and unset.");
  }
  if (!hasExactKeys(stamp, ["filter", "pipeline"])) {
    throw new Error("The retention manifest stamp must have exactly filter and pipeline.");
  }
  const redactionFilter = nonEmptyFilter(redaction.filter, "redaction");
  const unset = redaction.unset;
  if (
    !Array.isArray(unset) ||
    unset.length === 0 ||
    !unset.every((field) => typeof field === "string" && /^[A-Za-z0-9_]+$/.test(field))
  ) {
    throw new Error("The retention manifest redaction unset must be a non-empty list of top-level field names.");
  }
  const stampFilter = nonEmptyFilter(stamp.filter, "stamp");
  if (!sameJson(stamp.pipeline, canonicalStampPipeline(retentionMs))) {
    throw new Error(
      "The retention manifest stamp pipeline must be one $set of expires_at to the $add of the observation time ($ifNull of observed_at and createdAt) and retention_ms.",
    );
  }
  return {
    ns,
    retention_ms: retentionMs,
    redaction: { filter: redactionFilter, unset: [...(unset as string[])] },
    stamp: { filter: stampFilter, pipeline: canonicalStampPipeline(retentionMs) },
  };
}

const MANIFEST = loadRetentionManifest(manifestJson);

/** The wire redaction. The API parity spec builds `$unset` from `unset` the same way and pins it to `buildUnmatchedRedactionUpdate()`. */
function buildUnset(unset: readonly string[]): { $unset: Record<string, ""> } {
  return { $unset: Object.fromEntries(unset.map((field) => [field, ""])) as Record<string, ""> };
}

/**
 * Stamp rows whose deadline falls before the start of the current UTC day.
 * `$$NOW` is the server clock, truncated to the day so a dry-run and an apply
 * on the same UTC day count the same rows. The `$type` guard keeps out rows
 * without an observation time: the stamp writes null for them, and a null
 * would otherwise compare below every date.
 */
function expiredByDayStartQuery(manifest: RetentionManifest): Record<string, unknown> {
  return {
    $and: [
      manifest.stamp.filter,
      {
        $expr: {
          $and: [
            { $eq: [{ $type: OBSERVATION_TIME }, "date"] },
            {
              $lt: [
                OBSERVATION_TIME,
                { $subtract: [{ $dateTrunc: { date: "$$NOW", unit: "day", timezone: "UTC" } }, manifest.retention_ms] },
              ],
            },
          ],
        },
      },
    ],
  };
}

/** Stamp rows where `observed_at` and `createdAt` are both missing or null. */
function withoutObservationTimeQuery(manifest: RetentionManifest): Record<string, unknown> {
  return { $and: [manifest.stamp.filter, { observed_at: null }, { createdAt: null }] };
}

/** How many untouched controls apply captures; verify retries a changed one with the next. */
const UNTOUCHED_CONTROLS = 3;

/** An untouched control must outlive the run by this margin, so the TTL monitor cannot delete it mid-run. */
const UNTOUCHED_MIN_LIFETIME_MS = 3_600_000;

/**
 * Documents neither update touches and that the TTL monitor will not delete
 * within the hour: a null or missing `expires_at` compares below any date.
 */
function untouchedQuery(manifest: RetentionManifest): Record<string, unknown> {
  return {
    $nor: [manifest.redaction.filter, manifest.stamp.filter],
    $expr: { $gt: ["$expires_at", { $add: ["$$NOW", UNTOUCHED_MIN_LIFETIME_MS] }] },
  };
}

interface Control {
  id: unknown;
  /** `$bsonSize` of the document without the observation fields. */
  size: number;
  /** `$toHashedIndexKey` of the same document, as a decimal string. */
  hash: string;
}

interface ControlSnapshot {
  /**
   * `_id` of the lowest-_id document the redaction matches. Verify checks it
   * on the observation fields plus `_id` only: it must carry none of them.
   */
  redactionId: unknown;
  /**
   * `_id` of the lowest-_id document the stamp matches. Verify checks it on
   * `expires_at` plus `_id` only: it must carry the field.
   *
   * Either control may be missing at verify: the TTL monitor deleting a
   * stamped row past the window is the intended outcome, so that passes.
   */
  stampId: unknown;
  /**
   * Whole-document fingerprints of the (up to three) lowest-_id documents
   * neither update touches. Verify passes this check when any one comes back
   * identical: an update that touched documents outside its filter changes
   * all of them, while an app write rarely changes all three inside one run.
   */
  untouched: Control[];
}

/**
 * Controls are captured by apply immediately before the first write and held
 * only in memory, keyed by the plan object the CLI passes on to verify. They
 * never enter the printed plan or the digest.
 */
const controls = new WeakMap<RetentionPlan, ControlSnapshot>();

interface UpdatedCounts {
  redacted: number;
  stamped: number;
}

/**
 * Each update reply's `n` (documents the multi update matched), keyed the same
 * way. A legacy app version can write a row between the plan and the update,
 * which the update then includes, so verify compares these with the plan:
 * changing more than the founder approved must not report PASS.
 */
const updatedCounts = new WeakMap<RetentionPlan, UpdatedCounts>();

/**
 * The server clock when `pendingDeletions` first ran for a plan, after the
 * stamp. Every row the stamp expired has a deadline before it, so once no row
 * with a deadline before it remains, the TTL monitor has deleted them all.
 * Rows whose deadline falls later are ordinary expiry rather than this
 * apply's, and are left out, so the collection's steady stream of expiring
 * rows cannot keep the count above zero.
 */
const deletionCutoffs = new WeakMap<RetentionPlan, Date>();

function countOf(reply: Record<string, unknown>, what: string): number {
  const n = reply.n;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) {
    throw new Error(`${what} returned no usable n; the retention step halts.`);
  }
  return n;
}

async function count(ctx: StepContext, manifest: RetentionManifest, query: Record<string, unknown>, what: string) {
  return countOf(await ctx.db.command("target", { count: manifest.ns, query }), `count for ${what}`);
}

async function aggregateRows(
  ctx: StepContext,
  manifest: RetentionManifest,
  pipeline: unknown[],
): Promise<Array<Record<string, unknown>>> {
  const reply = await ctx.db.command("target", { aggregate: manifest.ns, pipeline, cursor: {} });
  const batch = (reply.cursor as { firstBatch?: unknown } | undefined)?.firstBatch;
  if (!Array.isArray(batch)) throw new Error("aggregate returned no cursor; the retention step halts.");
  return batch as Array<Record<string, unknown>>;
}

/**
 * A count whose query needs the server clock. The `count` command has no
 * `$$NOW` on MongoDB 8.0 ("Builtin variable '$$NOW' is not available",
 * Location51144), so this is an aggregate of `$match` then `$count`, which
 * returns one document holding the count alone, or none when nothing matches.
 */
async function serverClockCount(
  ctx: StepContext,
  manifest: RetentionManifest,
  match: Record<string, unknown>,
  what: string,
): Promise<number> {
  const rows = await aggregateRows(ctx, manifest, [{ $match: match }, { $count: "n" }]);
  if (rows.length === 0) return 0;
  const [row] = rows;
  if (rows.length !== 1 || Object.keys(row!).join(",") !== "n") {
    throw new Error(`count for ${what} returned no usable n; the retention step halts.`);
  }
  return countOf(row!, `count for ${what}`);
}

/** Only `_id`, the BSON size and the hashed-index key of a document come back. */
function fingerprintStage(): Record<string, unknown> {
  return { $project: { _id: 1, size: { $bsonSize: "$$ROOT" }, hash: { $toHashedIndexKey: "$$ROOT" } } };
}

function toControl(row: Record<string, unknown>): Control {
  if (row._id === undefined || typeof row.size !== "number" || row.hash === undefined || row.hash === null) {
    throw new Error("The control fingerprint came back incomplete; the retention step halts.");
  }
  return { id: row._id, size: row.size, hash: String(row.hash) };
}

/**
 * Whole-document fingerprints, computed on the server: the observation fields
 * are removed in the pipeline first (matched rows keep theirs, and those
 * values must not reach any stage that returns anything), then only `_id`, the
 * BSON size and the hashed-index key come back.
 *
 * `$toHashedIndexKey` (MongoDB 7.0 or later) hashes numbers as 64-bit
 * integers, so a change to only the fractional part of a double is invisible
 * to it. That is acceptable for this control: it exists to catch an update
 * that touched documents outside its filter.
 */
async function untouchedFingerprints(ctx: StepContext, manifest: RetentionManifest): Promise<Control[]> {
  const rows = await aggregateRows(ctx, manifest, [
    { $match: untouchedQuery(manifest) },
    { $sort: { _id: 1 } },
    { $limit: UNTOUCHED_CONTROLS },
    { $unset: [...manifest.redaction.unset] },
    fingerprintStage(),
  ]);
  return rows.map(toControl);
}

async function fingerprintById(ctx: StepContext, manifest: RetentionManifest, id: unknown): Promise<Control | null> {
  const [row] = await aggregateRows(ctx, manifest, [
    { $match: { _id: id } },
    { $unset: [...manifest.redaction.unset] },
    fingerprintStage(),
  ]);
  return row === undefined ? null : toControl(row);
}

/** The `_id` of the lowest-_id document `filter` matches, and nothing else. */
async function firstMatchingId(ctx: StepContext, manifest: RetentionManifest, filter: Record<string, unknown>): Promise<unknown> {
  const [row] = await aggregateRows(ctx, manifest, [{ $match: filter }, { $sort: { _id: 1 } }, { $limit: 1 }, { $project: { _id: 1 } }]);
  if (row === undefined) return undefined;
  if (row._id === undefined) throw new Error("A control came back without an _id; the retention step halts.");
  return row._id;
}

/**
 * One boolean about a control document, computed on the server from `$type`
 * so no value comes back, or "missing" when the document is gone.
 */
async function controlFlag(
  ctx: StepContext,
  manifest: RetentionManifest,
  id: unknown,
  flag: string,
  expression: Record<string, unknown>,
): Promise<boolean | "missing"> {
  const [row] = await aggregateRows(ctx, manifest, [{ $match: { _id: id } }, { $project: { _id: 1, [flag]: expression } }]);
  if (row === undefined) return "missing";
  const value = row[flag];
  if (typeof value !== "boolean") throw new Error("A control check came back incomplete; the retention step halts.");
  return value;
}

/** The server's clock from `hello`, so the cutoff is the clock the TTL monitor deletes by. */
async function serverClock(ctx: StepContext): Promise<Date> {
  const time = (await ctx.db.command("target", { hello: 1 })).localTime;
  if (!(time instanceof Date) || Number.isNaN(time.getTime())) {
    throw new Error("hello returned no usable localTime; the retention step halts.");
  }
  return time;
}

function present(field: string): Record<string, unknown> {
  return { $ne: [{ $type: `$${field}` }, "missing"] };
}

function assertWriteAccepted(reply: Record<string, unknown>, which: string): void {
  const writeErrors = reply.writeErrors;
  if (Array.isArray(writeErrors) && writeErrors.length > 0) {
    const codes = writeErrors.map((error) => String((error as { code?: unknown }).code ?? "unknown"));
    throw new Error(`The ${which} update reported write errors (codes ${codes.join(", ")}).`);
  }
  if (reply.writeConcernError) {
    throw new Error(`The ${which} update reported a write concern error.`);
  }
}

async function sendUpdate(ctx: StepContext, manifest: RetentionManifest, which: string, q: Record<string, unknown>, u: unknown) {
  const reply = await ctx.db.command("target", {
    update: manifest.ns,
    updates: [{ q, u, multi: true }],
    ordered: true,
    writeConcern: { w: "majority" },
  });
  assertWriteAccepted(reply, which);
  return countOf(reply, `the ${which} update`);
}

function createRetentionStep(manifest: RetentionManifest): Step<RetentionPlan> & { readonly preApplyDump: readonly RetentionDumpPart[] } {
  const fields = manifest.redaction.unset;
  const retentionDays = manifest.retention_ms / DAY_MS;
  return {
    id: "backfill-gototrack-detection-retention",
    version: 1,
    summary:
      `#973: $unset ${fields.join(", ")} on unmatched ${manifest.ns} documents, then stamp expires_at = observation time + ` +
      `${retentionDays} days where it is missing; the stamp arms TTL deletion of rows past the window (irreversible; needs a pre-apply dump).`,
    requiresPreApplyDump: true,
    inputs: manifest,
    preApplyDump: [
      { name: "redaction", ns: manifest.ns, filter: manifest.redaction.filter, fields: [...fields] },
      { name: "stamp", ns: manifest.ns, filter: manifest.stamp.filter, fields: [] },
    ],
    // Each update's matched count against the documents the dump holds for its part.
    preApplyDumpCoverage: { redaction: "documents_redacted", stamp: "documents_stamped" },

    // Counts only, and no total: the collection gains a row on every app
    // switch, so a total would make every digest stale before it is confirmed.
    // Each count returns a number and nothing else.
    async plan(ctx: StepContext): Promise<RetentionPlan> {
      return {
        ns: `${ctx.database}.${manifest.ns}`,
        retention_days: retentionDays,
        redact_fields: [...fields],
        redaction_matched: await count(ctx, manifest, manifest.redaction.filter, "the redaction filter"),
        stamp_matched: await count(ctx, manifest, manifest.stamp.filter, "the stamp filter"),
        stamp_expired_by_day_start: await serverClockCount(ctx, manifest, expiredByDayStartQuery(manifest), "rows the stamp expires"),
        stamp_without_observation_time: await count(ctx, manifest, withoutObservationTimeQuery(manifest), "rows without an observation time"),
      };
    },

    async apply(ctx: StepContext, plan: RetentionPlan): Promise<void> {
      controls.set(plan, {
        redactionId: await firstMatchingId(ctx, manifest, manifest.redaction.filter),
        stampId: await firstMatchingId(ctx, manifest, manifest.stamp.filter),
        untouched: await untouchedFingerprints(ctx, manifest),
      });
      // Halting on a reply below exits 1 after a write, which the CLI reports
      // as a possibly changed target; a PASS without the counts is not possible.
      // A failed redaction throws before the stamp is sent.
      const redacted =
        plan.redaction_matched > 0 ? await sendUpdate(ctx, manifest, "redaction", manifest.redaction.filter, buildUnset(fields)) : 0;
      const stamped =
        plan.stamp_matched > 0 ? await sendUpdate(ctx, manifest, "stamp", manifest.stamp.filter, manifest.stamp.pipeline) : 0;
      updatedCounts.set(plan, { redacted, stamped });
    },

    async verify(ctx: StepContext, plan: RetentionPlan): Promise<VerifyResult> {
      const reasons: string[] = [];
      const carried = fields.join(", ").replace(/, ([^,]*)$/, " or $1");
      const remainingRedaction = await count(ctx, manifest, manifest.redaction.filter, "the redaction filter");
      if (remainingRedaction !== 0) {
        reasons.push(`${plan.ns}: ${remainingRedaction} unmatched documents still carry ${carried}.`);
      }
      const remainingStamp = await count(ctx, manifest, manifest.stamp.filter, "the stamp filter");
      if (remainingStamp !== 0) {
        reasons.push(`${plan.ns}: ${remainingStamp} documents still lack expires_at.`);
      }
      const updated = updatedCounts.get(plan);
      if (updated !== undefined && updated.redacted > plan.redaction_matched) {
        reasons.push(`${plan.ns}: the redaction updated ${updated.redacted} documents but the approved plan matched ${plan.redaction_matched}.`);
      }
      if (updated !== undefined && updated.stamped > plan.stamp_matched) {
        reasons.push(`${plan.ns}: the stamp updated ${updated.stamped} documents but the approved plan matched ${plan.stamp_matched}.`);
      }
      const snapshot = controls.get(plan);
      if (!snapshot) {
        reasons.push("No control documents were captured; verify must follow apply in the same run.");
        return { ok: false, reasons };
      }
      // A missing control passes both checks: the TTL monitor deleting a
      // stamped row past the window is the intended outcome.
      if (snapshot.redactionId !== undefined) {
        const carries = await controlFlag(ctx, manifest, snapshot.redactionId, "carries", { $or: fields.map(present) });
        if (carries === true) {
          reasons.push(`${plan.ns}: the redaction control document still carries ${carried} after apply.`);
        }
      }
      if (snapshot.stampId !== undefined) {
        const stamped = await controlFlag(ctx, manifest, snapshot.stampId, "stamped", present("expires_at"));
        if (stamped === false) {
          reasons.push(`${plan.ns}: the stamp control document still lacks expires_at after apply.`);
        }
      }
      if (snapshot.untouched.length > 0) {
        let identical = false;
        // A changed control is retried with the next one, up to all of them.
        for (const control of snapshot.untouched) {
          const after = await fingerprintById(ctx, manifest, control.id);
          if (after !== null && after.size === control.size && after.hash === control.hash) {
            identical = true;
            break;
          }
        }
        if (!identical) {
          const n = snapshot.untouched.length;
          const which = n === 1 ? "the untouched control document" : `all ${n} untouched control documents`;
          const cause = n === 1 ? "an app write to it" : "an app write to each of them";
          reasons.push(`${plan.ns}: control mismatch: ${which} changed or disappeared after apply; ${cause} during the update also causes this.`);
        }
      }
      return { ok: reasons.length === 0, reasons };
    },

    counts(plan: RetentionPlan): Counts {
      return {
        documents_to_redact: plan.redaction_matched,
        documents_to_stamp: plan.stamp_matched,
        documents_expired_on_stamp: plan.stamp_expired_by_day_start,
        documents_without_observation_time: plan.stamp_without_observation_time,
      };
    },

    appliedCounts(plan: RetentionPlan): Counts {
      const updated = updatedCounts.get(plan);
      if (updated === undefined) {
        throw new Error("No update counts were recorded; appliedCounts must follow apply in the same run.");
      }
      return { documents_redacted: updated.redacted, documents_stamped: updated.stamped };
    },

    // The stamp's deletions are carried out by the TTL monitor about once a
    // minute, so main() polls this before it takes applied_at. `$lt` against
    // a date matches only dates, which are all the TTL index deletes, so a
    // row stamped with a null deadline is never counted. Majority read
    // concern: zero means the deletions are majority-committed.
    async pendingDeletions(ctx: StepContext, plan: RetentionPlan): Promise<number> {
      let cutoff = deletionCutoffs.get(plan);
      if (cutoff === undefined) {
        cutoff = await serverClock(ctx);
        deletionCutoffs.set(plan, cutoff);
      }
      const reply = await ctx.db.command("target", {
        count: manifest.ns,
        query: { expires_at: { $lt: cutoff } },
        readConcern: { level: "majority" },
      });
      return countOf(reply, "count of rows past their deadline");
    },
  };
}

export const backfillGototrackDetectionRetention = createRetentionStep(MANIFEST);
