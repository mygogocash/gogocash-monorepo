import { pgStripUsersMarkersSql } from 'src/admin/admin-3e2c-pg.helpers';
import { pgSql, type PgSqlFragment } from 'src/data-access/postgres/pg-sql';

/**
 * The `SET` list of a write that records or takes back a member's inviter on
 * PostgreSQL (#9097).
 *
 * Migration 0055 keeps what MongoDB held beside `referred_by`:
 * `referred_by_kind` and `referred_by_raw` for a value that was not a string,
 * and the `stored_null_keys` and `extra` markers for an explicit null. A
 * member read decodes those first, so a write that set `referred_by` alone
 * still read as the old value. This writes them all as the admin repair does
 * (`referral-attribution-repair.postgres.adapter.ts`), and stamps the row, as
 * Mongoose stamps `updatedAt` on MongoDB. `null` takes the inviter back and
 * leaves no inviter at all, as MongoDB's `$unset` does.
 *
 * The filter beside it still decides which rows the write may touch: a "no
 * inviter yet" write also requires `referred_by_raw IS NULL`, because an
 * inviter the import kept raw is an inviter.
 */
export function pgInviterSetSql(inviterHex: string | null): PgSqlFragment {
  return pgSql`
    referred_by = ${inviterHex},
    referred_by_kind = NULL,
    referred_by_raw = NULL,
    updated_at = now(),
    ${pgStripUsersMarkersSql(['referred_by', 'updatedAt', 'updated_at'])}
  `;
}
