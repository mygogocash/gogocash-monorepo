// Apply one erasure-ledger entry to Postgres (I9 replay; #3390).
// Idempotent: anonymises identity.users when present and live, deletes the
// resurrected raw.docs image for gogocash.users, and marks postgres in
// stores_completed. Missing tables are skipped (pre-D1 / partial loads).

import type { SqlQueryable } from "../sql/client.ts";
import { documentKeyOf, USERS_NS, userIdToHex } from "./ids.ts";
import { markStoreCompleted, type ErasureLedgerEntry } from "./ledger.ts";

export interface ApplyErasureResult {
  /** identity.users rows updated (0 or 1). */
  readonly usersAnonymized: number;
  /** raw.docs rows deleted for the users namespace. */
  readonly rawDeleted: number;
  /** True when the relation was missing (skipped). */
  readonly usersTableMissing: boolean;
}

async function relationExists(sql: SqlQueryable, regclass: string): Promise<boolean> {
  const { rows } = await sql.query<{ ok: boolean }>(`SELECT to_regclass($1) IS NOT NULL AS ok`, [regclass]);
  return rows[0]?.ok === true;
}

/**
 * Re-apply one ledger entry to Postgres. Safe to call twice: a second pass
 * finds anonymized_at set and raw.docs already gone.
 */
export async function applyErasureToPostgres(
  sql: SqlQueryable,
  entry: ErasureLedgerEntry,
  now: Date = new Date(),
): Promise<ApplyErasureResult> {
  const hex = userIdToHex(entry.userId);
  if (hex === null) throw new TypeError("user-id-length");

  let usersAnonymized = 0;
  let rawDeleted = 0;
  const usersTableMissing = !(await relationExists(sql, "identity.users"));

  if (!usersTableMissing) {
    const updated = await sql.query(
      `UPDATE identity.users
          SET anonymized_at = COALESCE(anonymized_at, $2::timestamptz),
              disabled = true,
              email = NULL,
              mobile = NULL,
              username = '',
              "verified_phone_e164" = NULL,
              "avatar_url" = '',
              address = '',
              city = '',
              state = '',
              "updatedAt" = $2::timestamptz
        WHERE id = $1::text
          AND (
            anonymized_at IS NULL
            OR email IS NOT NULL
            OR mobile IS NOT NULL
            OR "verified_phone_e164" IS NOT NULL
          )`,
      [hex, now.toISOString()],
    );
    usersAnonymized = updated.rowCount;
  }

  if (await relationExists(sql, "raw.docs")) {
    const key = documentKeyOf(entry.userId);
    const deleted = await sql.query(`DELETE FROM raw.docs WHERE ns = $1::text AND id = $2::bytea`, [
      USERS_NS,
      key,
    ]);
    rawDeleted = deleted.rowCount;
  }

  await markStoreCompleted(sql, entry.userId, entry.erasedAt, "postgres");

  return { usersAnonymized, rawDeleted, usersTableMissing };
}
