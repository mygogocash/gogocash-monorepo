// toPg: one raw BSON document to its D1 rows (D2, plan section 4).
//
// The law it keeps with ./to-mongo is
//   equivalentV1(raw, toMongo(model, toPg(model, raw))).equal
// and, because every typed cell is self-verified and everything else is kept
// verbatim, the bytes come back identical.

import { BSON_TYPE, BsonWalkError, validateDocument } from "../bson-walk.ts";
import { childCodec } from "./children.ts";
import {
  encodeFields,
  envelopeBytes,
  EXTRA_EJSON,
  EXTRA_JSONB,
  findElement,
  idTextOf,
  source,
  type EncodeContext,
  type Envelope,
} from "./codec.ts";
import { linkOwners } from "./link-owner.ts";
import { EXTRA_BSON, TTL_COLUMN, type TransformModel } from "./model.ts";
import { TransformError, type PgCell, type PgRows } from "./rows.ts";
import { dateCell } from "./time.ts";
import { deriveTtl } from "./ttl.ts";

/**
 * The rows of one document. Throws a TransformError (code and value-free path)
 * for a malformed source, a missing _id, an _id whose row key another type's
 * _id could share ('id-ambiguous'), a string-like, regex or Decimal128 _id
 * with no canonical key text ('id-unrepresentable') or a contract with
 * several TTL indexes; every other value is carried, typed or verbatim.
 */
export function toPg(model: TransformModel, raw: Uint8Array): PgRows {
  if (!(raw instanceof Uint8Array)) {
    throw new TypeError("toPg reads raw BSON bytes (Uint8Array)");
  }
  try {
    validateDocument(raw);
  } catch (error) {
    if (error instanceof BsonWalkError) {
      throw new TransformError("malformed-source", "");
    }
    throw error;
  }
  if (model.ttl?.kind === "multiple") {
    throw new TransformError("ttl-multiple", "");
  }
  const s = source(raw);
  const id = findElement(s, 0, 0, ["_id"]);
  if (id === undefined) throw new TransformError("id-missing", "_id");

  const idText = idTextOf(s, id);
  if (idText === null) throw new TransformError("id-unrepresentable", "_id");

  const context: EncodeContext = {
    s,
    collection: model.namespace.collection,
    idText,
    anomalies: [],
    children: [],
    childCodec,
  };
  const cells: Record<string, PgCell> = {};
  const envelope: Envelope = {};
  const fields = encodeFields(
    context,
    model.slots,
    cells,
    { start: 0, depth: 0, at: "" },
    envelope,
  );
  cells[EXTRA_EJSON] = fields.extraEjson;
  cells[EXTRA_JSONB] = fields.extraJsonb;
  const bson = envelopeBytes(envelope);
  if (bson !== null) cells[EXTRA_BSON] = bson;

  if (model.ttl !== null) {
    const micros = deriveTtl(raw, findElement(s, 0, 0, model.ttl.segments));
    // The expiry instant: the indexed date plus expireAfterSeconds, kept only
    // inside PG's timestamptz range.
    cells[TTL_COLUMN] =
      micros === null
        ? null
        : dateCell(micros / 1000n + model.ttl.offsetMicros / 1000n);
  }

  let owners: PgRows["linkOwners"] = [];
  let counts: PgRows["linkCounts"] = null;
  if (model.linkField !== null) {
    // identity.mycashback_link_owner.user_id is ObjectId hex: a users
    // document keyed otherwise cannot own a link and is refused, loudly.
    if (id.type !== BSON_TYPE.objectId) {
      throw new TransformError("link-owner-id", "_id");
    }
    const linked = linkOwners(
      context.idText,
      raw,
      findElement(s, 0, 0, [model.linkField]),
    );
    owners = linked.rows;
    counts = linked.counts;
  }
  return {
    parent: { table: model.table, cells },
    children: context.children,
    linkOwners: owners,
    linkCounts: counts,
    anomalies: context.anomalies,
  };
}

/** The D1 CHECK on an ObjectId key column (packages/db/src/ddl/emit.ts). */
const OBJECT_ID_KEY = /^[0-9a-f]{24}$/;

/**
 * Whether D1's key CHECK accepts the rows' key: a table keyed by a declared
 * ObjectId takes only 24 lowercase hex. An _id of another type in such a
 * table round-trips through the envelope, but its key text fails that CHECK
 * at load (#3025 open question 1), so the roundtrip check counts it.
 */
export function keyPassesCheck(model: TransformModel, rows: PgRows): boolean {
  const key = model.slots[0]?.shape;
  if (
    key?.kind !== "id" ||
    key.tag !== null ||
    key.declared !== BSON_TYPE.objectId
  ) {
    return true;
  }
  const text = rows.parent.cells[key.column];
  return typeof text === "string" && OBJECT_ID_KEY.test(text);
}
