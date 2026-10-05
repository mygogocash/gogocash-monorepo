// The counts behind the D4 evidence exports (#3020 S4), read-only.
//
// From the bridge's store, in one REPEATABLE READ, READ ONLY transaction, so
// every count comes from one snapshot and the server refuses any write:
// - sync.checkpoint.state. Without the raw zone the bridge keeps no
//   dead-letter queue: a group that cannot be applied halts the bridge
//   instead, so the halted group is the only dead letter (1 when HALTED,
//   0 when STREAMING).
// - count(*) of sync.unmapped_events. No procedure resolves an unmapped event
//   yet, so every row is unresolved.
// - sync.stream_counts, the CRUD events per (ns, op) the applier added in each
//   group's own transaction.
//
// From the source, listCollections only: the collections whose
// changeStreamPreAndPostImages is not enabled (plan §7.1, every collection
// needs it before D4).

import type { ChangeOp } from "../../../../packages/data-model/src/index.ts";
import type { SqlClient } from "../sql/client.ts";
import { EvidenceError, type StreamCount } from "./records.ts";

export type CheckpointStateName = "STREAMING" | "HALTED" | "RESEED_REQUIRED";

export interface BridgeCounts {
  readonly state: CheckpointStateName;
  /** 1 when HALTED or RESEED_REQUIRED, 0 when STREAMING. */
  readonly deadLetters: number;
  readonly unresolvedUnmappedEvents: bigint;
  /** Sorted by ns, then op. */
  readonly streamCounts: readonly (StreamCount & { readonly events: bigint })[];
}

const STATES: ReadonlySet<string> = new Set<CheckpointStateName>(["STREAMING", "HALTED", "RESEED_REQUIRED"]);
const OPS: ReadonlySet<string> = new Set<ChangeOp>(["insert", "update", "replace", "delete"]);

/**
 * The bridge's counts, or null when the store was never initialised (no sync
 * schema, or no checkpoint row). Throws a SqlError when a query fails and an
 * EvidenceError coded scan-malformed when a row is not what the schema
 * allows.
 */
export async function collectBridgeCounts(sql: SqlClient): Promise<BridgeCounts | null> {
  return sql.transaction(async (tx) => {
    // The first statement of the transaction, so it sets the snapshot.
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const ready = await tx.query<{ ready: boolean }>(
      "SELECT to_regclass('sync.checkpoint') IS NOT NULL AS ready",
    );
    if (ready.rows[0]?.ready !== true) return null;
    const checkpoint = await tx.query<{ state: unknown }>("SELECT state FROM sync.checkpoint WHERE id = 1");
    const row = checkpoint.rows[0];
    if (row === undefined) return null;
    if (typeof row.state !== "string" || !STATES.has(row.state)) throw new EvidenceError("scan-malformed");
    const state = row.state as CheckpointStateName;

    const unmapped = await tx.query<{ n: unknown }>("SELECT count(*) AS n FROM sync.unmapped_events");
    const unresolved = unmapped.rows[0]?.n;
    if (typeof unresolved !== "bigint") throw new EvidenceError("scan-malformed");

    const { rows } = await tx.query<{ ns: unknown; op: unknown; events: unknown }>(
      "SELECT ns, op, events FROM sync.stream_counts ORDER BY ns, op",
    );
    const streamCounts = rows.map(({ ns, op, events }) => {
      if (typeof ns !== "string" || typeof op !== "string" || !OPS.has(op) || typeof events !== "bigint") {
        throw new EvidenceError("scan-malformed");
      }
      return { ns, op: op as ChangeOp, events };
    });

    return {
      state,
      deadLetters: state === "STREAMING" ? 0 : 1,
      unresolvedUnmappedEvents: unresolved,
      streamCounts,
    };
  });
}

/** One listCollections entry, as much of it as the scan reads. */
export interface CollectionInfoLike {
  readonly name?: unknown;
  readonly options?: unknown;
}

/** The read-only slice of a MongoDB Db the scan needs. */
export interface CollectionLister {
  listCollections(
    filter: { readonly type: "collection" },
    options: { readonly nameOnly: false },
  ): { toArray(): Promise<readonly CollectionInfoLike[]> };
}

function imagesEnabled(options: unknown): boolean {
  if (typeof options !== "object" || options === null) return false;
  const images = (options as { changeStreamPreAndPostImages?: unknown }).changeStreamPreAndPostImages;
  return typeof images === "object" && images !== null && (images as { enabled?: unknown }).enabled === true;
}

/**
 * How many of the database's collections lack changeStreamPreAndPostImages
 * (anything but `enabled: true`). Views, time series and system.* are not
 * counted. Throws an EvidenceError coded scan-malformed on an entry without
 * a name.
 */
export async function countNamespacesWithoutImages(db: CollectionLister): Promise<number> {
  const collections = await db.listCollections({ type: "collection" }, { nameOnly: false }).toArray();
  let count = 0;
  for (const info of collections) {
    if (typeof info.name !== "string") throw new EvidenceError("scan-malformed");
    if (info.name.startsWith("system.")) continue;
    if (!imagesEnabled(info.options)) count += 1;
  }
  return count;
}
