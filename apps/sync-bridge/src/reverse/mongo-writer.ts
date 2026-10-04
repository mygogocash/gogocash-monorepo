// The reverse consumer's Mongo writer (#3016 V2; plan section 8.1): the raw
// driver, never Mongoose, as whatever user the caller's client authenticates
// as (bridge_reverse; credentials and roles come from #3015).
//
// Every write waits for { w: 'majority', j: true } under the caller's
// timeoutMS, and an unacknowledged result is a failure, so the consumer
// deletes outbox rows only after Mongo has durably taken the write. A
// MongoServerError keeps its numeric code and nothing else: an E11000
// message quotes the duplicate key's value, and the error object carries it
// again in keyValue and errorResponse, so neither the message nor the
// original error (not even as a cause) leaves this file.

import type { Document, Filter, MongoClient } from "mongodb";

import { ReverseError, type MongoOp } from "./project.ts";

export type WriteResult =
  | { readonly kind: "update" | "replace"; readonly matched: number; readonly upserted: boolean }
  | { readonly kind: "delete"; readonly deleted: number };

/** Where the consumer sends its writes: Mongo in production, a double in tests. */
export interface ReverseTarget {
  /** Resolves only once the write is acknowledged; rejects with a value-free error otherwise. */
  write(op: MongoOp): Promise<WriteResult>;
}

export interface MongoReverseTargetOptions {
  /** The client-side operation timeout (CSOT) for each write, in milliseconds. */
  readonly timeoutMS: number;
}

const WRITE_CONCERN = { w: "majority", j: true } as const;

/** Driver error class names (MongoNetworkError, MongoOperationTimeoutError, ...): fixed identifiers. */
const DRIVER_ERROR = /^Mongo[A-Za-z]*Error$/;

/**
 * The value-free form of whatever a write threw: its numeric server code, or
 * a driver error class name, and nothing else. The consumer applies it to any
 * target's error too, so a test double cannot leak a message either.
 */
export function writeErrorOf(error: unknown, ns: string): ReverseError {
  if (error instanceof ReverseError) return error;
  if (typeof error === "object" && error !== null) {
    const { code, name } = error as { code?: unknown; name?: unknown };
    if (typeof code === "number" && Number.isInteger(code)) return new ReverseError("mongo-write-failed", ns, code);
    if (typeof name === "string" && DRIVER_ERROR.test(name)) return new ReverseError("mongo-write-failed", ns, name);
  }
  return new ReverseError("mongo-write-failed", ns);
}

function acknowledged(result: { readonly acknowledged: boolean }, ns: string): void {
  if (result.acknowledged !== true) throw new ReverseError("mongo-write-failed", ns, "unacknowledged");
}

export function createMongoReverseTarget(client: MongoClient, options: MongoReverseTargetOptions): ReverseTarget {
  const { timeoutMS } = options;
  if (!Number.isInteger(timeoutMS) || timeoutMS <= 0) {
    throw new RangeError("timeoutMS must be a positive integer");
  }
  const concern = { writeConcern: WRITE_CONCERN, timeoutMS };

  return {
    async write(op) {
      // `db.collection`: the database name has no dot, the collection may.
      const dot = op.ns.indexOf(".");
      const collection = client.db(op.ns.slice(0, dot)).collection(op.ns.slice(dot + 1));
      const filter = { _id: op.key } as Filter<Document>;
      try {
        if (op.kind === "delete") {
          const result = await collection.deleteOne(filter, concern);
          acknowledged(result, op.ns);
          return { kind: "delete", deleted: result.deletedCount };
        }
        const result =
          op.kind === "update"
            ? await collection.updateOne(filter, op.update as Document, { ...concern, upsert: true })
            : await collection.replaceOne(filter, op.document, { ...concern, upsert: true });
        acknowledged(result, op.ns);
        return { kind: op.kind, matched: result.matchedCount, upserted: result.upsertedCount > 0 };
      } catch (error) {
        throw writeErrorOf(error, op.ns);
      }
    },
  };
}
