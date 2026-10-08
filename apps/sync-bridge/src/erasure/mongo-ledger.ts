// Mongo half of the erasure ledger (migration window; #3390).
// Nest appends here on anonymize so entries survive a Postgres restore.
// Replay loads rows newer than the restore point into sync.erasure_ledger,
// then applies. Collection name is fixed; never purged by account erasure.

import type { Collection, Db } from "mongodb";
import { Binary, ObjectId } from "mongodb";

import type { SqlClient } from "../sql/client.ts";
import { userIdFromHex } from "./ids.ts";
import {
  markStoreCompleted,
  recordErasure,
  type ErasureLedgerEntry,
  type ErasureStore,
} from "./ledger.ts";

export const MONGO_ERASURE_LEDGER = "erasure_ledger";

export interface MongoErasureRecordInput {
  readonly userIdHex: string;
  readonly emailHmac: Uint8Array | null;
  readonly phoneHmac: Uint8Array | null;
  readonly erasedAt: Date;
  readonly store?: ErasureStore;
}

function collection(db: Db): Collection {
  return db.collection(MONGO_ERASURE_LEDGER);
}

function asBinary(bytes: Uint8Array | null): Binary | null {
  return bytes === null ? null : new Binary(Buffer.from(bytes));
}

function fromBinary(value: unknown): Uint8Array | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Binary) return Uint8Array.from(value.buffer);
  if (Buffer.isBuffer(value)) return Uint8Array.from(value);
  if (value instanceof Uint8Array) return value;
  return null;
}

/** Append (or no-op) one Mongo ledger row. Idempotent on (user_id, erased_at). */
export async function recordMongoErasure(
  db: Db,
  input: MongoErasureRecordInput,
): Promise<"inserted" | "exists"> {
  const userId = userIdFromHex(input.userIdHex);
  if (userId === null) throw new TypeError("user-id-hex");
  const store = input.store ?? "mongo";
  const oid = ObjectId.createFromHexString(input.userIdHex);
  const result = await collection(db).updateOne(
    { user_id: oid, erased_at: input.erasedAt },
    {
      $setOnInsert: {
        user_id: oid,
        email_hmac: asBinary(input.emailHmac),
        phone_hmac: asBinary(input.phoneHmac),
        erased_at: input.erasedAt,
        stores_completed: [store],
        recorded_at: new Date(),
      },
    },
    { upsert: true },
  );
  return result.upsertedCount === 1 ? "inserted" : "exists";
}

/** Entries with erased_at strictly newer than restorePoint, oldest first. */
export async function listMongoErasureEntriesNewerThan(
  db: Db,
  restorePoint: Date,
): Promise<ErasureLedgerEntry[]> {
  const cursor = collection(db)
    .find({ erased_at: { $gt: restorePoint } })
    .sort({ erased_at: 1, user_id: 1 });
  const out: ErasureLedgerEntry[] = [];
  for await (const doc of cursor) {
    const oid = doc.user_id;
    if (!(oid instanceof ObjectId)) continue;
    const userId = userIdFromHex(oid.toHexString());
    if (userId === null) continue;
    const erasedAt = doc.erased_at instanceof Date ? doc.erased_at : new Date(doc.erased_at);
    if (Number.isNaN(erasedAt.getTime())) continue;
    const stores = Array.isArray(doc.stores_completed)
      ? doc.stores_completed.filter((s: unknown): s is ErasureStore => s === "mongo" || s === "postgres")
      : [];
    out.push({
      userId,
      emailHmac: fromBinary(doc.email_hmac),
      phoneHmac: fromBinary(doc.phone_hmac),
      erasedAt,
      storesCompleted: stores,
    });
  }
  return out;
}

/**
 * Copy Mongo ledger rows newer than restorePoint into sync.erasure_ledger.
 * Returns how many rows were inserted (existed already are skipped).
 */
export async function syncMongoLedgerIntoPostgres(
  sql: SqlClient,
  db: Db,
  restorePoint: Date,
): Promise<{ readonly loaded: number; readonly inserted: number; readonly entries: ErasureLedgerEntry[] }> {
  const entries = await listMongoErasureEntriesNewerThan(db, restorePoint);
  let inserted = 0;
  for (const entry of entries) {
    const result = await recordErasure(sql, {
      userId: entry.userId,
      emailHmac: entry.emailHmac,
      phoneHmac: entry.phoneHmac,
      erasedAt: entry.erasedAt,
      store: "mongo",
    });
    if (result === "inserted") inserted += 1;
    if (entry.storesCompleted.includes("postgres")) {
      await markStoreCompleted(sql, entry.userId, entry.erasedAt, "postgres");
    }
  }
  return { loaded: entries.length, inserted, entries };
}
