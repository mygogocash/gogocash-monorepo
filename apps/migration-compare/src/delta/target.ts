// What the in-window delta verify (#3011, #3017) reads from Postgres beyond
// the nightly compare's TargetReader (../compare/target.ts), whose rawDocs
// and rowsAfter it reuses:
//
// - keysAfter lists the raw.docs keys the #3020 bridge wrote after a cluster
//   time, by keyset over the (ns, id) primary key, so no page re-reads a row
//   and no document is fetched: only the keys of documents that changed are
//   read, never a whole namespace.
// - checkpointAt reads the newest committed group's clusterTime, the
//   statement apps/sync-bridge/src/flip/barrier.ts polls for lag 0.
//
// Every value stays bytes; nothing is decoded. Errors name a column, never
// its content.

import type { SqlParam, SqlQueryable, SqlRows } from "../sql/session.ts";

const DEFAULT_BATCH_SIZE = 500;

/** One raw.docs key the bridge wrote after a cluster time. */
export interface ChangedRow {
  readonly ns: string;
  /** The {_id} key document, as raw.docs.id holds it. */
  readonly key: Uint8Array;
}

export interface ChangedRowsReader {
  /** Every key whose cluster_time is after `sinceKey` ((t << 32) | i), by (ns, id). */
  keysAfter(sinceKey: bigint): AsyncIterable<ChangedRow>;
  /** The newest committed group's group_max_cluster_time, or null with no group. */
  checkpointAt(): Promise<bigint | null>;
}

const FIRST_KEYS =
  "SELECT ns, id FROM raw.docs WHERE cluster_time > $1 ORDER BY ns, id LIMIT $2";
// The row comparison walks the primary key from the last key returned; ns is
// COLLATE "C", so the order is byte order on both columns.
const NEXT_KEYS =
  "SELECT ns, id FROM raw.docs WHERE cluster_time > $1 AND (ns, id) > ($2::text, $3::bytea) ORDER BY ns, id LIMIT $4";
const CHECKPOINT_AT =
  "SELECT group_max_cluster_time AS at FROM sync.checkpoint_history ORDER BY seq DESC LIMIT 1";

export function sqlChangedRowsReader(
  session: SqlQueryable,
  options: { readonly batchSize?: number } = {},
): ChangedRowsReader {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new RangeError("batch-size-invalid");
  }
  return {
    async *keysAfter(sinceKey) {
      let last: ChangedRow | null = null;
      for (;;) {
        const params: readonly SqlParam[] =
          last === null
            ? [sinceKey, batchSize]
            : [sinceKey, last.ns, last.key, batchSize];
        const { rows }: SqlRows<{ ns: unknown; id: unknown }> =
          await session.query(last === null ? FIRST_KEYS : NEXT_KEYS, params);
        for (const row of rows) {
          if (typeof row.ns !== "string") throw new TypeError("text-expected: ns");
          if (!(row.id instanceof Uint8Array)) throw new TypeError("bytea-expected: id");
          last = { ns: row.ns, key: row.id };
          yield last;
        }
        if (rows.length < batchSize) return;
      }
    },

    async checkpointAt() {
      const { rows } = await session.query<{ at: unknown }>(CHECKPOINT_AT);
      const at = rows[0]?.at;
      if (at === undefined) return null;
      if (typeof at !== "bigint") throw new TypeError("int8-expected: at");
      return at;
    },
  };
}
