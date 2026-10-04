// The source check of a rebuilt post-image (#3020 S4; plan §7.1, "Missing
// post-image": rebuild, mark, alert and re-verify).
//
// A delta rebuild cannot always reproduce the source exactly: mongod 8.0.28
// reports a field that a pipeline update moves to the end of its document in
// updatedFields, exactly as an in-place $set. So before a rebuilt image is
// written, the applier reads the document as the source held it at the
// group's commit clusterTime and requires the same bytes.
//
// The read is one `find` on the bridge's own database with readConcern
// `snapshot` and `atClusterTime` set to the group's max clusterTime, so a
// later write to the same document never makes an exact rebuild look wrong.
// It is read-only, sent through db.command with `raw: true` so the document
// comes back as the server's bytes, and filtered by the documentKey's fields,
// each with $eq (on a replica set, `_id` alone). The snapshot exists only
// inside the server's minSnapshotHistoryWindowInSeconds (300 s by default);
// past it the server refuses the read (SnapshotTooOld) and the applier
// halts, because the image can no longer be proven.
//
// Nothing here logs. A failure is thrown as it is and the applier replaces
// it with a value-free halt code; no value, id or message leaves the applier.

import { BSON, Timestamp, type Db, type Document } from "mongodb";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { BSON_TYPE } from "../../../../packages/data-model/src/bson-walk.ts";
import type { SourceImageReader } from "../apply/applier.ts";
import { CaptureError, elementsOf, nameOf } from "./decode.ts";
import { cursorBytes } from "./stream.ts";

/**
 * The documentKey as a filter, each field matched with $eq. The key is
 * decoded without promoting values, so every BSON type is sent back as it
 * came (an int32 stays an int32, a Long stays a Long).
 */
function filterOf(documentKey: Uint8Array): Document {
  const key = BSON.deserialize(documentKey, { promoteValues: false, promoteBuffers: false, bsonRegExp: true });
  const filter: Document = {};
  for (const [name, value] of Object.entries(key)) {
    Object.defineProperty(filter, name, { value: { $eq: value }, enumerable: true, writable: true, configurable: true });
  }
  return filter;
}

/** The first document of a raw `find` reply's firstBatch, copied, or null when it is empty. */
function firstDocument(reply: unknown): Uint8Array | null {
  const cursor = cursorBytes(reply);
  const batch = elementsOf(cursor).find((el) => nameOf(cursor, el) === "firstBatch");
  if (batch === undefined || batch.type !== BSON_TYPE.array) throw new CaptureError("malformed-event");
  const [first] = elementsOf(cursor, batch.valueStart, 1);
  if (first === undefined) return null;
  if (first.type !== BSON_TYPE.object) throw new CaptureError("malformed-event");
  return new Uint8Array(cursor.subarray(first.valueStart, first.valueEnd));
}

/** Reads source documents at a cluster time from `db`, the database the bridge streams. */
export function createSnapshotImageReader(db: Db): SourceImageReader {
  const prefix = `${db.databaseName}.`;
  return {
    async read(ns: string, documentKey: Uint8Array, at: OplogTs): Promise<Uint8Array | null> {
      // The stream is database-level, so every namespace is in `db`.
      if (!ns.startsWith(prefix) || ns.length === prefix.length) throw new CaptureError("malformed-event");
      const reply = await db.command(
        {
          find: ns.slice(prefix.length),
          filter: filterOf(documentKey),
          limit: 1,
          singleBatch: true,
          readConcern: { level: "snapshot", atClusterTime: new Timestamp({ t: at.t, i: at.i }) },
        },
        { raw: true },
      );
      return firstDocument(reply);
    },
  };
}
