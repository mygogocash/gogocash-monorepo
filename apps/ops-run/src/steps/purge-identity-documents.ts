/**
 * D0.5: remove the withdrawn `id_card` and `passport` fields from every user
 * document, as `apps/api/scripts/purge-identity-document-fields.ts` does.
 *
 * ops-run has no mongoose and no API schemas, so the purge is a declarative
 * manifest (`manifests/purge-identity-documents.json`). The API jest spec
 * `src/migration/ops-run-purge-manifest.parity.spec.ts` pins its filter and
 * update to the reviewed script, and the manifest is the step's `inputs`, so a
 * changed manifest invalidates an old digest.
 *
 * IRREVERSIBLE: the values exist nowhere else, so apply needs
 * `--pre-apply-dump <evidence key>`, and ops-run takes a field-only dump of
 * `_id` plus the purged fields of every document the manifest filter matches
 * under that key before the update (`preApplyDump`, src/pre-apply-dump.ts).
 * Version 2 added the dump.
 *
 * The step itself never reads an identity value: counts run server side, the
 * purged control is checked by `$type` only, and the untouched controls are
 * fingerprinted server side (see `fingerprints`). The dump is the only read
 * of the values, and it writes them to the restricted dump location, never to
 * the output.
 */

import type { Counts, PreApplyDumpPart, Step, StepContext, VerifyResult } from "../types.ts";
import manifestJson from "../../manifests/purge-identity-documents.json" with { type: "json" };

export interface PurgeManifest {
  /** Collection name inside the target database. */
  ns: string;
  filter: Record<string, unknown>;
  unset: string[];
}

export interface PurgePlan {
  /** `<db>.<collection>`. */
  ns: string;
  /** Fields apply removes. */
  unset: string[];
  /** Documents the manifest filter matches: carrying any of the fields, empty defaults included. */
  matched: number;
  /** The subset holding a non-empty value, which is the data apply destroys. */
  populated: number;
}

function loadManifest(raw: unknown): PurgeManifest {
  const manifest = raw as Partial<PurgeManifest> | null;
  const keys = manifest && typeof manifest === "object" ? Object.keys(manifest).sort().join(",") : "";
  if (keys !== "filter,ns,unset") {
    throw new Error("The purge manifest must have exactly ns, filter and unset.");
  }
  const { ns, filter, unset } = manifest as PurgeManifest;
  if (typeof ns !== "string" || !/^[A-Za-z0-9_.-]+$/.test(ns) || ns.startsWith("system.")) {
    throw new Error("The purge manifest ns must be a plain, non-system collection name.");
  }
  if (typeof filter !== "object" || filter === null || Array.isArray(filter) || Object.keys(filter).length === 0) {
    throw new Error("The purge manifest filter must be a non-empty object.");
  }
  if (
    !Array.isArray(unset) ||
    unset.length === 0 ||
    !unset.every((field) => typeof field === "string" && /^[A-Za-z0-9_]+$/.test(field))
  ) {
    throw new Error("The purge manifest unset must be a non-empty list of top-level field names.");
  }
  return { ns, filter, unset: [...unset] };
}

const MANIFEST = loadManifest(manifestJson);

/** The wire update. The API parity spec builds `$unset` from `unset` the same way and pins it to `buildPurgeUpdate()`. */
function buildUnset(unset: readonly string[]): { $unset: Record<string, ""> } {
  return { $unset: Object.fromEntries(unset.map((field) => [field, ""])) as Record<string, ""> };
}

/** Mirrors `populatedIdentityDocumentFilter()`: a field present with a value other than "" or null. */
function populatedFilter(unset: readonly string[]): Record<string, unknown> {
  return { $or: unset.map((field) => ({ [field]: { $exists: true, $nin: ["", null] } })) };
}

/** How many untouched controls apply captures; verify retries a changed one with the next. */
const UNTOUCHED_CONTROLS = 3;

interface Control {
  id: unknown;
  /** `$bsonSize` of the document without the purged fields. */
  size: number;
  /** `$toHashedIndexKey` of the same document, as a decimal string. */
  hash: string;
}

interface ControlSnapshot {
  /**
   * `_id` of the lowest-_id document apply purges. Verify checks it on the
   * fields the update touches plus `_id` only (it must exist and carry none of
   * the fields), so an ordinary app write to its other fields cannot fail an
   * irreversible purge.
   */
  purgedId: unknown;
  /**
   * Whole-document fingerprints of the (up to three) lowest-_id documents the
   * filter does not match. Verify passes this check when any one of them comes
   * back identical: an update that touched non-matching documents changes all
   * of them, while an app write rarely changes all three inside one update.
   */
  untouched: Control[];
}

/**
 * Controls are captured by apply immediately before the write and held only in
 * memory, keyed by the plan object the CLI passes on to verify. They never
 * enter the printed plan or the digest, so a user editing their profile
 * between dry-run and apply cannot make the operator's digest stale.
 */
const controls = new WeakMap<PurgePlan, ControlSnapshot>();

/**
 * The update reply's `n` (documents the multi update matched), keyed the same
 * way. A document that gains a field between the plan and the update is
 * purged too, so verify compares this with `plan.matched`: purging more than
 * the founder approved must not report PASS.
 */
const purgedCounts = new WeakMap<PurgePlan, number>();

function countOf(reply: Record<string, unknown>, what: string): number {
  const n = reply.n;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) {
    throw new Error(`${what} returned no usable n; the purge step halts.`);
  }
  return n;
}

async function count(ctx: StepContext, manifest: PurgeManifest, query: Record<string, unknown>, what: string) {
  return countOf(await ctx.db.command("target", { count: manifest.ns, query }), `count for ${what}`);
}

async function aggregateRows(ctx: StepContext, manifest: PurgeManifest, pipeline: unknown[]): Promise<Array<Record<string, unknown>>> {
  const reply = await ctx.db.command("target", { aggregate: manifest.ns, pipeline, cursor: {} });
  const batch = (reply.cursor as { firstBatch?: unknown } | undefined)?.firstBatch;
  if (!Array.isArray(batch)) throw new Error("aggregate returned no cursor; the purge step halts.");
  return batch as Array<Record<string, unknown>>;
}

/** Only `_id`, the BSON size and the hashed-index key of a document come back. */
function fingerprintStage(): Record<string, unknown> {
  return { $project: { _id: 1, size: { $bsonSize: "$$ROOT" }, hash: { $toHashedIndexKey: "$$ROOT" } } };
}

function toControl(row: Record<string, unknown>): Control {
  if (row._id === undefined || typeof row.size !== "number" || row.hash === undefined || row.hash === null) {
    throw new Error("The control fingerprint came back incomplete; the purge step halts.");
  }
  return { id: row._id, size: row.size, hash: String(row.hash) };
}

/**
 * Whole-document fingerprints, computed on the server: the purged fields are
 * removed in the pipeline first (a no-op on these documents, which do not
 * match the filter, but it keeps identity values out of every stage that
 * returns anything), then only `_id`, the BSON size and the hashed-index key
 * come back. No field value leaves the server.
 *
 * `$toHashedIndexKey` (MongoDB 7.0 or later) hashes numbers as 64-bit
 * integers, so a change to only the fractional part of a double is invisible
 * to it. That is acceptable for this control: it exists to catch an update
 * that touched documents the filter does not match.
 */
async function fingerprints(
  ctx: StepContext,
  manifest: PurgeManifest,
  match: Record<string, unknown>,
  limit: number,
): Promise<Control[]> {
  const rows = await aggregateRows(ctx, manifest, [
    { $match: match },
    { $sort: { _id: 1 } },
    { $limit: limit },
    { $unset: [...manifest.unset] },
    fingerprintStage(),
  ]);
  return rows.map(toControl);
}

async function fingerprintById(ctx: StepContext, manifest: PurgeManifest, id: unknown): Promise<Control | null> {
  const [row] = await aggregateRows(ctx, manifest, [{ $match: { _id: id } }, { $unset: [...manifest.unset] }, fingerprintStage()]);
  return row === undefined ? null : toControl(row);
}

/** The `_id` of the lowest-_id document the filter matches, and nothing else. */
async function firstMatchingId(ctx: StepContext, manifest: PurgeManifest): Promise<unknown> {
  const [row] = await aggregateRows(ctx, manifest, [
    { $match: manifest.filter },
    { $sort: { _id: 1 } },
    { $limit: 1 },
    { $project: { _id: 1 } },
  ]);
  if (row === undefined) return undefined;
  if (row._id === undefined) throw new Error("The purged control came back without an _id; the purge step halts.");
  return row._id;
}

/**
 * The purged control on the fields the update touches plus `_id`: whether the
 * document still exists and whether it still carries any purged field. Only a
 * boolean comes back, computed from `$type`, never a value.
 */
async function purgedControlState(ctx: StepContext, manifest: PurgeManifest, id: unknown): Promise<"missing" | "carries" | "clean"> {
  const [row] = await aggregateRows(ctx, manifest, [
    { $match: { _id: id } },
    { $project: { _id: 1, carries: { $or: manifest.unset.map((field) => ({ $ne: [{ $type: `$${field}` }, "missing"] })) } } },
  ]);
  if (row === undefined) return "missing";
  if (typeof row.carries !== "boolean") throw new Error("The purged control check came back incomplete; the purge step halts.");
  return row.carries ? "carries" : "clean";
}

function assertWriteAccepted(reply: Record<string, unknown>): void {
  const writeErrors = reply.writeErrors;
  if (Array.isArray(writeErrors) && writeErrors.length > 0) {
    const codes = writeErrors.map((error) => String((error as { code?: unknown }).code ?? "unknown"));
    throw new Error(`The purge update reported write errors (codes ${codes.join(", ")}).`);
  }
  if (reply.writeConcernError) {
    throw new Error("The purge update reported a write concern error.");
  }
}

/** The dump covers exactly what the update destroys: the manifest's documents and fields. */
function dumpParts(manifest: PurgeManifest): PreApplyDumpPart[] {
  return [{ name: "identity-fields", ns: manifest.ns, filter: manifest.filter, fields: [...manifest.unset] }];
}

function createPurgeStep(manifest: PurgeManifest): Step<PurgePlan> {
  return {
    id: "purge-identity-documents",
    version: 2,
    summary: `D0.5: $unset ${manifest.unset.join(", ")} on every ${manifest.ns} document carrying them (irreversible; needs a pre-apply dump).`,
    requiresPreApplyDump: true,
    inputs: manifest,
    preApplyDump: dumpParts(manifest),
    // The update's matched count against the documents the dump holds.
    preApplyDumpCoverage: { "identity-fields": "documents_purged" },

    async plan(ctx: StepContext): Promise<PurgePlan> {
      return {
        ns: `${ctx.database}.${manifest.ns}`,
        unset: [...manifest.unset],
        matched: await count(ctx, manifest, manifest.filter, "the manifest filter"),
        populated: await count(ctx, manifest, populatedFilter(manifest.unset), "populated values"),
      };
    },

    async apply(ctx: StepContext, plan: PurgePlan): Promise<void> {
      controls.set(plan, {
        purgedId: await firstMatchingId(ctx, manifest),
        untouched: await fingerprints(ctx, manifest, { $nor: [manifest.filter] }, UNTOUCHED_CONTROLS),
      });
      if (plan.matched === 0) {
        purgedCounts.set(plan, 0);
        return;
      }
      const reply = await ctx.db.command("target", {
        update: manifest.ns,
        updates: [{ q: manifest.filter, u: buildUnset(manifest.unset), multi: true }],
        ordered: true,
        writeConcern: { w: "majority" },
      });
      assertWriteAccepted(reply);
      // Halting here exits 1 after the write, which the CLI reports as a
      // possibly changed target; a PASS without the count is not possible.
      purgedCounts.set(plan, countOf(reply, "the purge update"));
    },

    async verify(ctx: StepContext, plan: PurgePlan): Promise<VerifyResult> {
      const reasons: string[] = [];
      const remaining = await count(ctx, manifest, manifest.filter, "the manifest filter");
      if (remaining !== 0) {
        reasons.push(`${plan.ns}: ${remaining} documents still carry ${manifest.unset.join(" or ")}.`);
      }
      const purged = purgedCounts.get(plan);
      if (purged !== undefined && purged > plan.matched) {
        reasons.push(`${plan.ns}: the update purged ${purged} documents but the approved plan matched ${plan.matched}.`);
      }
      const snapshot = controls.get(plan);
      if (!snapshot) {
        reasons.push("No control documents were captured; verify must follow apply in the same run.");
        return { ok: false, reasons };
      }
      if (snapshot.purgedId !== undefined) {
        const state = await purgedControlState(ctx, manifest, snapshot.purgedId);
        if (state === "missing") {
          reasons.push(`${plan.ns}: the purged control document is missing after apply.`);
        } else if (state === "carries") {
          reasons.push(`${plan.ns}: the purged control document still carries ${manifest.unset.join(" or ")} after apply.`);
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

    counts(plan: PurgePlan): Counts {
      return { documents_matched: plan.matched, documents_with_values: plan.populated };
    },

    appliedCounts(plan: PurgePlan): Counts {
      const purged = purgedCounts.get(plan);
      if (purged === undefined) throw new Error("No purge count was recorded; appliedCounts must follow apply in the same run.");
      return { documents_purged: purged };
    },
  };
}

export const purgeIdentityDocuments: Step<PurgePlan> = createPurgeStep(MANIFEST);
