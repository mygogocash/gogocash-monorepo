// What the compare reads from the Postgres point-in-time copy (#3017 K3).
//
// raw.docs (the #3020 bridge's capture zone) holds, per namespace and
// change-stream documentKey, the exact BSON of applyDisposition(post-image)
// and the cluster time it was written at. The reader fetches documents in
// batches, never one query per document, and pages through keys by keyset
// so no page re-reads a row. Every value stays bytes; nothing is decoded.
//
// Typed rows cannot be read back from SQL yet: the D1 draft DDL has no
// _extra_bson, <col>_neg_zero or <col>__subtype columns until #3026, so only
// test fakes implement TypedRowsReader.

import type {
  PgRows,
  TransformModel,
} from "../../../../packages/data-model/src/index.ts";
import type { SqlParam, SqlQueryable } from "../sql/session.ts";
import { keyHex } from "./key.ts";

const DEFAULT_TARGET_BATCH_SIZE = 500;

export interface TargetReader {
  /** The raw.docs documents of `keys` in `ns`, by keyHex; absent keys are left out. */
  rawDocs(
    ns: string,
    keys: readonly Uint8Array[],
  ): Promise<ReadonlyMap<string, Uint8Array>>;
  /** Rows per namespace. */
  rawCounts(): Promise<ReadonlyMap<string, bigint>>;
  /** Every key of `ns`, in bytea order. */
  rawKeys(ns: string): AsyncIterable<Uint8Array>;
  /** Rows whose cluster_time is after `t0Key` ((t << 32) | i). */
  rowsAfter(t0Key: bigint): Promise<bigint>;
}

export interface TypedRowsReader {
  /** The typed rows of `keys` in `ns`, by keyHex; absent keys are left out. */
  rows(
    ns: string,
    model: TransformModel,
    keys: readonly Uint8Array[],
  ): Promise<ReadonlyMap<string, PgRows>>;
}

const RAW_DOCS =
  "SELECT id, doc FROM raw.docs WHERE ns = $1 AND id = ANY($2::bytea[])";
const RAW_COUNTS = "SELECT ns, count(*) AS n FROM raw.docs GROUP BY ns";
const RAW_KEYS =
  "SELECT id FROM raw.docs WHERE ns = $1 AND id > $2 ORDER BY id LIMIT $3";
const ROWS_AFTER = "SELECT count(*) AS n FROM raw.docs WHERE cluster_time > $1";

/** A bytea cell. The error names the column, never its content. */
function bytesOf(value: unknown, column: string): Uint8Array {
  if (!(value instanceof Uint8Array))
    throw new TypeError(`bytea-expected: ${column}`);
  return value;
}

/** An int8 count; the adapter contract makes it a bigint. */
function countOf(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value))
    return BigInt(value);
  throw new TypeError("int8-expected: n");
}

export function sqlTargetReader(
  session: SqlQueryable,
  options: { readonly batchSize?: number } = {},
): TargetReader {
  const batchSize = options.batchSize ?? DEFAULT_TARGET_BATCH_SIZE;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new RangeError("batch-size-invalid");
  }
  return {
    async rawDocs(ns, keys) {
      const found = new Map<string, Uint8Array>();
      for (let at = 0; at < keys.length; at += batchSize) {
        const batch: readonly Uint8Array[] = keys.slice(at, at + batchSize);
        const params: readonly SqlParam[] = [ns, batch];
        const { rows } = await session.query<{ id: unknown; doc: unknown }>(
          RAW_DOCS,
          params,
        );
        for (const row of rows) {
          found.set(keyHex(bytesOf(row.id, "id")), bytesOf(row.doc, "doc"));
        }
      }
      return found;
    },

    async rawCounts() {
      const { rows } = await session.query<{ ns: unknown; n: unknown }>(
        RAW_COUNTS,
      );
      const counts = new Map<string, bigint>();
      for (const row of rows) {
        if (typeof row.ns !== "string")
          throw new TypeError("text-expected: ns");
        counts.set(row.ns, countOf(row.n));
      }
      return counts;
    },

    async *rawKeys(ns) {
      let after: Uint8Array = new Uint8Array(0);
      for (;;) {
        const { rows } = await session.query<{ id: unknown }>(RAW_KEYS, [
          ns,
          after,
          batchSize,
        ]);
        for (const row of rows) {
          after = bytesOf(row.id, "id");
          yield after;
        }
        if (rows.length < batchSize) return;
      }
    },

    async rowsAfter(t0Key) {
      const { rows } = await session.query<{ n: unknown }>(ROWS_AFTER, [t0Key]);
      return countOf(rows[0]?.n);
    },
  };
}
