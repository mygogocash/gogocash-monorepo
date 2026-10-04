// The reverse consumer's codecs (#3016 V2; plan section 8.1): how one
// namespace's document is rebuilt from Postgres, in the consumer's snapshot,
// and how an outbox doc_id names its Mongo _id.
//
// toMongoCodec wraps the D2 toMongo (packages/data-model), which the plan
// names as the reverse mirror's encoder. The rows come from a caller-supplied
// reader; the SQL-to-PgRows reader for real tables needs the per-field-group
// metadata of #3026 and is not part of V2.

import { ObjectId } from "mongodb";

import { toMongo, type PgRows, type TransformModel } from "../../../../packages/data-model/src/index.ts";
import type { SqlQueryable } from "../sql/client.ts";
import { ReverseError } from "./project.ts";

export interface ReverseCodec {
  /**
   * The document Postgres holds for `docId`, as raw BSON, read through `tx`
   * (so in the consumer's REPEATABLE READ snapshot); null when the row is
   * gone. A NULL column whose field is not in _null_present must be absent,
   * and an explicit null must stay null.
   */
  read(tx: SqlQueryable, docId: string): Promise<Uint8Array | null>;
  /**
   * The _id the doc_id text names. Throws ReverseError key-invalid when the
   * text names none, or key-ambiguous when it could name more than one
   * (a mixed-type _id cannot be rebuilt from text alone).
   */
  key(docId: string): unknown;
}

/** One document's D1 rows, read through the consumer's transaction; null when the row is gone. */
export type ReadRows = (tx: SqlQueryable, docId: string) => Promise<PgRows | null>;

/** A codec over a contracted table: the rows `readRows` returns, through the D2 toMongo. */
export function toMongoCodec(
  model: TransformModel,
  readRows: ReadRows,
  key: (docId: string) => unknown,
): ReverseCodec {
  return {
    async read(tx, docId) {
      const rows = await readRows(tx, docId);
      return rows === null ? null : toMongo(model, rows);
    },
    key,
  };
}

/** The canonical ObjectId text, as the D1 id column and the outbox store it. */
const OBJECT_ID_TEXT = /^[0-9a-f]{24}$/;

/** An ObjectId _id from 24 lower-case hex digits; anything else is key-invalid. */
export function objectIdKey(docId: string): ObjectId {
  if (!OBJECT_ID_TEXT.test(docId)) throw new ReverseError("key-invalid");
  return ObjectId.createFromHexString(docId);
}
