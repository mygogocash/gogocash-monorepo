// Dual-store erasure presence scan for I9 (#3390; plan I5 scope, id-only
// registers excepted). Counts erased subjects that are still "present" as
// live PII after a restore. Value-free: returns counts only.

import { ObjectId, type Db } from "mongodb";

import type { SqlClient } from "../sql/client.ts";
import { documentKeyOf, USERS_NS, userIdToHex } from "./ids.ts";
import type { ErasureLedgerEntry } from "./ledger.ts";

export interface ErasureScanResult {
  /** Subjects in the replay set that still look live in Postgres. */
  readonly postgresPresent: number;
  /** Subjects in the replay set that still look live in Mongo (null when no Mongo). */
  readonly mongoPresent: number | null;
  /** postgresPresent + mongoPresent (mongo counted as 0 when null). */
  readonly erasedSubjectsPresent: number;
  readonly scanned: number;
}

async function relationExists(sql: SqlClient, regclass: string): Promise<boolean> {
  const { rows } = await sql.query<{ ok: boolean }>(`SELECT to_regclass($1) IS NOT NULL AS ok`, [regclass]);
  return rows[0]?.ok === true;
}

async function postgresPresent(sql: SqlClient, entry: ErasureLedgerEntry): Promise<boolean> {
  const hex = userIdToHex(entry.userId);
  if (hex === null) return false;

  if (await relationExists(sql, "identity.users")) {
    const { rows } = await sql.query<{ n: bigint }>(
      `SELECT count(*)::bigint AS n FROM identity.users
        WHERE id = $1::text
          AND (
            anonymized_at IS NULL
            OR email IS NOT NULL
            OR mobile IS NOT NULL
            OR "verified_phone_e164" IS NOT NULL
          )`,
      [hex],
    );
    if (Number(rows[0]?.n ?? 0n) > 0) return true;
  }

  if (await relationExists(sql, "raw.docs")) {
    const key = documentKeyOf(entry.userId);
    const { rows } = await sql.query<{ n: bigint }>(
      `SELECT count(*)::bigint AS n FROM raw.docs WHERE ns = $1::text AND id = $2::bytea`,
      [USERS_NS, key],
    );
    if (Number(rows[0]?.n ?? 0n) > 0) return true;
  }

  return false;
}

async function isPresentInMongo(db: Db, entry: ErasureLedgerEntry): Promise<boolean> {
  const hex = userIdToHex(entry.userId);
  if (hex === null) return false;
  const doc = await db.collection("users").findOne(
    {
      _id: ObjectId.createFromHexString(hex),
      $or: [
        { anonymized_at: null },
        { anonymized_at: { $exists: false } },
        { email: { $type: "string", $ne: "" } },
        { mobile: { $type: "string", $ne: "" } },
        { verified_phone_e164: { $type: "string", $ne: "" } },
      ],
    },
    { projection: { _id: 1 } },
  );
  return doc !== null;
}

/**
 * Scan the replay set. PASS when erasedSubjectsPresent === 0.
 * When mongo is omitted, only Postgres is checked (mongoPresent = null).
 */
export async function scanErasedSubjects(
  sql: SqlClient,
  entries: readonly ErasureLedgerEntry[],
  mongo?: Db,
): Promise<ErasureScanResult> {
  let postgresPresentCount = 0;
  let mongoPresentCount = 0;
  for (const entry of entries) {
    if (await postgresPresent(sql, entry)) postgresPresentCount += 1;
    if (mongo !== undefined && (await isPresentInMongo(mongo, entry))) {
      mongoPresentCount += 1;
    }
  }
  const mongoResult = mongo === undefined ? null : mongoPresentCount;
  return {
    postgresPresent: postgresPresentCount,
    mongoPresent: mongoResult,
    erasedSubjectsPresent: postgresPresentCount + (mongoResult ?? 0),
    scanned: entries.length,
  };
}
