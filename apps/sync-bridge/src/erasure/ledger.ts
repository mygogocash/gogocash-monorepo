// Postgres erasure ledger (sync.erasure_ledger; plan §11.2; #3390).
// Append-only register of erasures: user id, keyed HMACs, time, stores
// completed. I9 replays entries newer than a restore point. Never prints
// user ids or contact digests.

import { createHash } from "node:crypto";

import type { SqlClient, SqlQueryable } from "../sql/client.ts";

export type ErasureStore = "mongo" | "postgres";

export interface ErasureLedgerEntry {
  readonly userId: Uint8Array;
  readonly emailHmac: Uint8Array | null;
  readonly phoneHmac: Uint8Array | null;
  readonly erasedAt: Date;
  readonly storesCompleted: readonly ErasureStore[];
}

export interface ErasureLedgerRecordInput {
  readonly userId: Uint8Array;
  readonly emailHmac: Uint8Array | null;
  readonly phoneHmac: Uint8Array | null;
  readonly erasedAt: Date;
  readonly store: ErasureStore;
}

const STORE = /^(mongo|postgres)$/;

function asStores(raw: unknown): ErasureStore[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((s): s is ErasureStore => typeof s === "string" && STORE.test(s));
}

/** Upsert one ledger row; re-recording the same (user_id, erased_at) is a no-op. */
export async function recordErasure(
  sql: SqlQueryable,
  input: ErasureLedgerRecordInput,
): Promise<"inserted" | "exists"> {
  if (input.userId.byteLength !== 12) throw new TypeError("user-id-length");
  const { rows } = await sql.query<{ inserted: boolean }>(
    `INSERT INTO sync.erasure_ledger (user_id, email_hmac, phone_hmac, erased_at, stores_completed)
     VALUES ($1::bytea, $2::bytea, $3::bytea, $4::timestamptz, ARRAY[$5::text]::text[])
     ON CONFLICT (user_id, erased_at) DO NOTHING
     RETURNING true AS inserted`,
    [
      input.userId,
      input.emailHmac,
      input.phoneHmac,
      input.erasedAt.toISOString(),
      input.store,
    ],
  );
  return rows.length > 0 ? "inserted" : "exists";
}

/** Mark a store completed on an existing row (idempotent). */
export async function markStoreCompleted(
  sql: SqlQueryable,
  userId: Uint8Array,
  erasedAt: Date,
  store: ErasureStore,
): Promise<void> {
  await sql.query(
    `UPDATE sync.erasure_ledger
        SET stores_completed = (
          SELECT ARRAY(SELECT DISTINCT unnest(stores_completed || ARRAY[$3::text]::text[]) ORDER BY 1)
        )
      WHERE user_id = $1::bytea AND erased_at = $2::timestamptz`,
    [userId, erasedAt.toISOString(), store],
  );
}

/** Entries with erased_at strictly newer than restorePoint, oldest first. */
export async function listErasureEntriesNewerThan(
  sql: SqlClient,
  restorePoint: Date,
): Promise<ErasureLedgerEntry[]> {
  const { rows } = await sql.query<{
    user_id: Uint8Array;
    email_hmac: Uint8Array | null;
    phone_hmac: Uint8Array | null;
    erased_at: Date;
    stores_completed: unknown;
  }>(
    `SELECT user_id, email_hmac, phone_hmac, erased_at, stores_completed
       FROM sync.erasure_ledger
      WHERE erased_at > $1::timestamptz
      ORDER BY erased_at ASC, user_id ASC`,
    [restorePoint.toISOString()],
  );
  return rows.map((row) => ({
    userId: row.user_id,
    emailHmac: row.email_hmac,
    phoneHmac: row.phone_hmac,
    erasedAt: row.erased_at instanceof Date ? row.erased_at : new Date(row.erased_at),
    storesCompleted: asStores(row.stores_completed),
  }));
}

/** Value-free plan facts for the entries that would be replayed. */
export function erasurePlanFacts(entries: readonly ErasureLedgerEntry[]): {
  readonly entry_count: number;
  readonly with_email_hmac: number;
  readonly with_phone_hmac: number;
  readonly already_postgres: number;
  readonly entries_sha256: string;
} {
  const hash = createHash("sha256");
  let withEmail = 0;
  let withPhone = 0;
  let alreadyPg = 0;
  for (const entry of entries) {
    if (entry.emailHmac !== null) withEmail += 1;
    if (entry.phoneHmac !== null) withPhone += 1;
    if (entry.storesCompleted.includes("postgres")) alreadyPg += 1;
    hash.update(Buffer.from(entry.userId));
    hash.update("|");
    hash.update(entry.erasedAt.toISOString());
    hash.update("\n");
  }
  return {
    entry_count: entries.length,
    with_email_hmac: withEmail,
    with_phone_hmac: withPhone,
    already_postgres: alreadyPg,
    entries_sha256: hash.digest("hex").slice(0, 16),
  };
}
