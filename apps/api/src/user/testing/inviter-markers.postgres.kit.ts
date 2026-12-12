import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { PostgresReferralAttributionRepairAdapter } from 'src/admin/referrals/referral-attribution-repair.postgres.adapter';
import { pgTable, toPgExecutor } from 'src/data-access/postgres/pg-sql';

import { insertEncodedUserRow } from '../user-account.postgres.adapter';

/**
 * #9097: the inviter markers of migration 0055 beside `referred_by`, for the
 * specs that check a write keeps them in step the way the admin repair's
 * writes do.
 */
export interface InviterMarkers {
  referred_by: string | null;
  referred_by_kind: string | null;
  referred_by_raw: unknown;
  stored_null_keys: string[] | null;
  extra: unknown;
}

/**
 * Seeds a member with the move's own encoder, so its inviter markers are the
 * ones the import left: `null` a stored null, an ObjectId an inviter kept
 * raw, no value no inviter key.
 */
export async function seedImportedMember(
  pool: Pool,
  schema: string,
  id: Types.ObjectId,
  referredBy?: string | null | Types.ObjectId,
): Promise<void> {
  await insertEncodedUserRow(
    toPgExecutor(pool),
    pgTable('users', schema),
    pgTable('user_mycashback_links', schema),
    {
      _id: id,
      id_firebase: `fb-${id.toHexString()}`,
      ...(referredBy === undefined ? {} : { referred_by: referredBy }),
    },
  );
}

/** The member's inviter markers, and when its row was last written. */
export async function readInviterMarkers(
  pool: Pool,
  schema: string,
  id: Types.ObjectId,
): Promise<InviterMarkers & { updated_at: Date | null }> {
  const res = await pool.query<InviterMarkers & { updated_at: Date | null }>(
    `SELECT referred_by, referred_by_kind, referred_by_raw,
            stored_null_keys, extra, updated_at
       FROM "${schema}".users WHERE id = $1`,
    [id.toHexString()],
  );
  const row = res.rows[0];
  if (!row) throw new Error('no such member');
  return row;
}

/** The admin repair's own inviter writes, the ones to match. */
export function adminRepairInviterWrites(pool: Pool, schema: string) {
  return new PostgresReferralAttributionRepairAdapter(pool, schema).store();
}

/**
 * Expects `member` to carry the inviter markers `adminTwin` carries after the
 * admin repair's write, and both rows to be stamped as written, as Mongoose
 * stamps `updatedAt` on MongoDB. Returns the markers.
 */
export async function expectSameInviterMarkers(
  pool: Pool,
  schema: string,
  member: Types.ObjectId,
  adminTwin: Types.ObjectId,
): Promise<InviterMarkers> {
  const { updated_at: ours, ...ourMarkers } = await readInviterMarkers(
    pool,
    schema,
    member,
  );
  const { updated_at: admins, ...adminMarkers } = await readInviterMarkers(
    pool,
    schema,
    adminTwin,
  );
  expect(ourMarkers).toEqual(adminMarkers);
  expect(ours).toBeInstanceOf(Date);
  expect(admins).toBeInstanceOf(Date);
  return ourMarkers;
}
