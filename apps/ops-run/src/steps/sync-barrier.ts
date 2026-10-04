/**
 * The sync barrier (zero-loss plan §8 step 2, §8.1 flip step 1 and §9.4
 * T+15; #3016, #3014): one `{_id, at}` document inserted into
 * `<db>.sync_barrier`, where `<db>` is the database OPS_RUN_MONGO_URI names.
 * Which database holds sync_barrier is a founder fact (#3177 question 4), so
 * it is that configuration and nothing in this step.
 *
 * The forward bridge mirrors the insert like any other write. sync_barrier
 * has no code contract, so the document lands in raw.docs only, keyed by the
 * BSON of `{_id: <id>}`, and apps/sync-bridge/src/flip/barrier.ts waits, with
 * a bound, until that row is there and the bridge's checkpoint is at or past
 * the insert's operationTime. That is "lag 0": every write committed before
 * the barrier has been applied. So, once verify passes, ops-run prints both
 * for the operator to hand to the wait:
 *
 *   applied: barrier_id barrier-<YYYYMMDDTHHMMSSZ>-<8 hex>
 *   applied: operation_time Timestamp(<t>, <i>)
 *
 * It runs as the insert-only ops_barrier role (#3015 G6), which holds insert
 * on sync_barrier and nothing else, not even find. So plan sends only what
 * that role may send, `hello` (no privilege needed) and a `listCollections`
 * for sync_barrier with `authorizedCollections: true`, and verify judges the
 * insert's own reply (one document, an operationTime) without reading the
 * collection back. The guard (src/commands.ts) allows `insert` into
 * sync_barrier only, one `{_id, at}` document per command.
 *
 * Apply refuses before the insert, naming the reason in the error's code:
 *
 * - `CollectionMissing`: sync_barrier is not a regular collection of the
 *   target. The insert would create it (measured on 8.0.28: insert on the
 *   collection alone is enough) without changeStreamPreAndPostImages, so
 *   images-coverage would fail on it, and its `create` event would reach the
 *   bridge as an unmapped event. A privileged user creates it once, with
 *   images (apps/ops-run/README.md).
 * - `NotReplicaSet`: without a replica set there is no change stream to
 *   mirror the barrier and no operationTime to wait for.
 *
 * Every apply writes a new barrier, so the plan has nothing to count and the
 * digest binds state only: the namespace, whether the collection exists and
 * whether the target is a replica set. The `_id` and `at` are chosen at apply
 * time from the clock and 32 random bits, so they never enter the digest.
 */

import { randomBytes } from "node:crypto";

import { SYNC_BARRIER_COLLECTION, SYNC_BARRIER_ID_PATTERN } from "../commands.ts";
import type { CommandReply, Counts, Step, StepContext, VerifyResult } from "../types.ts";

export { SYNC_BARRIER_ID_PATTERN };

export interface SyncBarrierPlan {
  /** `<db>.sync_barrier`. */
  ns: string;
  /** sync_barrier is a regular collection of the target; apply refuses otherwise. */
  collection_exists: boolean;
  /** `hello` names a replica set; apply refuses otherwise. */
  replica_set: boolean;
  /** What apply sends: one document with exactly these fields, acknowledged by a majority. */
  barrier_insert: { documents: 1; fields: ["_id", "at"]; write_concern: "majority" };
}

export interface SyncBarrierOptions {
  /** The barrier's `at`, and the second in its `_id`. The real clock by default. */
  now?: () => Date;
  /** Eight lower-case hex characters. Four random bytes by default. */
  randomHex?: () => string;
}

interface InsertRecord {
  id: string;
  /** The reply's `n`, or null when it carried none. */
  n: number | null;
  /** The reply's `operationTime`, or null when it carried none. */
  operationTime: { t: number; i: number } | null;
}

/**
 * What apply recorded, keyed by the plan object main() passes on to verify,
 * appliedCounts and appliedFacts. Never part of the printed plan or digest.
 */
const inserts = new WeakMap<SyncBarrierPlan, InsertRecord>();

/**
 * A refusal or a rejected insert. main() prints a thrown error by name and
 * code name only (`SyncBarrierRefusal (CollectionMissing)`), so both are
 * fixed identifiers and the message is never printed.
 */
class SyncBarrierError extends Error {
  readonly codeName: string;

  constructor(name: string, codeName: string, message: string) {
    super(message);
    this.name = name;
    this.codeName = codeName;
  }
}

const IDENTIFIER = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const RANDOM_HEX = /^[0-9a-f]{8}$/;
const UINT32_MAX = 0xffff_ffff;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** A write error's server codeName when it is a plain identifier, else `Code<n>`, else `Unknown`; never its message. */
function codeNameOf(error: unknown): string {
  const record = asRecord(error);
  if (typeof record?.codeName === "string" && IDENTIFIER.test(record.codeName)) return record.codeName;
  if (typeof record?.code === "number" && Number.isSafeInteger(record.code) && record.code >= 0) return `Code${record.code}`;
  return "Unknown";
}

function isUint32(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= UINT32_MAX;
}

/** The reply's operationTime as `{t, i}`, or null when it carries no BSON Timestamp. */
function operationTimeOf(reply: CommandReply): { t: number; i: number } | null {
  const ts = asRecord(reply.operationTime);
  if (ts?._bsontype !== "Timestamp") return null;
  const { t, i } = ts;
  return isUint32(t) && isUint32(i) && t > 0 ? { t, i } : null;
}

/** `barrier-<YYYYMMDDTHHMMSSZ>-<hex>`; refuses a clock or random part that does not give that shape. */
function barrierId(at: Date, hex: string): string {
  if (!(at instanceof Date) || !Number.isFinite(at.getTime()) || typeof hex !== "string" || !RANDOM_HEX.test(hex)) {
    throw new SyncBarrierError("SyncBarrierRefusal", "BadBarrierId", "the clock or the random part gave no usable barrier id");
  }
  const iso = at.toISOString();
  const id = `barrier-${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z-${hex}`;
  if (!SYNC_BARRIER_ID_PATTERN.test(id)) {
    throw new SyncBarrierError("SyncBarrierRefusal", "BadBarrierId", "the clock gave no usable barrier id");
  }
  return id;
}

/** Halts on a write error or a write concern error, by code name only. */
function assertInsertAccepted(reply: CommandReply): void {
  const writeErrors = reply.writeErrors;
  if (Array.isArray(writeErrors) && writeErrors.length > 0) {
    throw new SyncBarrierError("SyncBarrierWriteError", codeNameOf(writeErrors[0]), "the barrier insert reported a write error");
  }
  if (reply.writeConcernError !== undefined && reply.writeConcernError !== null) {
    throw new SyncBarrierError(
      "SyncBarrierWriteConcernError",
      codeNameOf(reply.writeConcernError),
      "the barrier insert reported a write concern error",
    );
  }
}

function recordOf(plan: SyncBarrierPlan, what: string): InsertRecord {
  const record = inserts.get(plan);
  if (record === undefined) throw new Error(`No barrier insert was recorded; ${what} must follow apply in the same run.`);
  return record;
}

export function createSyncBarrierStep(options: SyncBarrierOptions = {}): Step<SyncBarrierPlan> {
  const now = options.now ?? (() => new Date());
  const randomHex = options.randomHex ?? (() => randomBytes(4).toString("hex"));

  return {
    id: "sync-barrier",
    version: 1,
    summary:
      "Insert one {_id, at} barrier into sync_barrier as ops_barrier, then print its _id and operationTime for the bridge's lag-0 wait (plan §8 step 2).",

    async plan(ctx: StepContext): Promise<SyncBarrierPlan> {
      const hello = await ctx.db.command("target", { hello: 1 });
      const reply = await ctx.db.command("target", {
        listCollections: 1,
        filter: { name: SYNC_BARRIER_COLLECTION },
        nameOnly: true,
        authorizedCollections: true,
      });
      const cursor = asRecord(reply.cursor);
      if (!cursor || !Array.isArray(cursor.firstBatch) || String(cursor.id) !== "0") {
        throw new Error("listCollections returned no single-batch cursor; the sync-barrier step halts.");
      }
      const exists = cursor.firstBatch.some((entry) => {
        const record = asRecord(entry);
        return record?.name === SYNC_BARRIER_COLLECTION && record.type === "collection";
      });
      return {
        ns: `${ctx.database}.${SYNC_BARRIER_COLLECTION}`,
        collection_exists: exists,
        replica_set: typeof hello.setName === "string" && hello.setName !== "",
        barrier_insert: { documents: 1, fields: ["_id", "at"], write_concern: "majority" },
      };
    },

    async apply(ctx: StepContext, plan: SyncBarrierPlan): Promise<void> {
      if (!plan.collection_exists) {
        throw new SyncBarrierError("SyncBarrierRefusal", "CollectionMissing", "sync_barrier is not a regular collection of the target");
      }
      if (!plan.replica_set) {
        throw new SyncBarrierError("SyncBarrierRefusal", "NotReplicaSet", "the target is not a replica set member");
      }
      const at = new Date(now().getTime());
      const id = barrierId(at, randomHex());
      const reply = await ctx.db.command("target", {
        insert: SYNC_BARRIER_COLLECTION,
        documents: [{ _id: id, at }],
        ordered: true,
        writeConcern: { w: "majority" },
      });
      assertInsertAccepted(reply);
      inserts.set(plan, {
        id,
        n: isUint32(reply.n) ? reply.n : null,
        operationTime: operationTimeOf(reply),
      });
    },

    async verify(_ctx: StepContext, plan: SyncBarrierPlan): Promise<VerifyResult> {
      const record = inserts.get(plan);
      if (record === undefined) {
        return { ok: false, reasons: ["No barrier insert was recorded; verify must follow apply in the same run."] };
      }
      const reasons: string[] = [];
      if (record.n === null) reasons.push("the barrier insert reply carried no document count.");
      else if (record.n !== 1) reasons.push(`the barrier insert reported ${record.n} documents inserted, not 1.`);
      if (record.operationTime === null) reasons.push("the barrier insert reply carried no operationTime, which the barrier wait needs.");
      return { ok: reasons.length === 0, reasons };
    },

    counts(): Counts {
      return {};
    },

    appliedCounts(plan: SyncBarrierPlan): Counts {
      return { barrier_documents_inserted: recordOf(plan, "appliedCounts").n ?? 0 };
    },

    appliedFacts(plan: SyncBarrierPlan): Readonly<Record<string, string>> {
      const { id, operationTime } = recordOf(plan, "appliedFacts");
      if (operationTime === null) throw new Error("No operationTime was recorded; appliedFacts must follow a verified apply.");
      return { barrier_id: id, operation_time: `Timestamp(${operationTime.t}, ${operationTime.i})` };
    },
  };
}

export const syncBarrier: Step<SyncBarrierPlan> = createSyncBarrierStep();
