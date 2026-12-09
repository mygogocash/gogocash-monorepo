import { Types } from 'mongoose';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  toPgPoolExecutor,
  type PgConnection,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import { affSub1ForUserId } from 'src/withdraw/conversion-user-id.util';

import {
  fromUtcIso,
  requireObjectIdHex,
  toIsoParam,
  utcCol,
} from '../admin-b2-pg.helpers';
import type {
  MemberMergeMembershipRow,
  MemberMergeUserRow,
} from './member-merge-facts';
import {
  MemberMergePort,
  type MemberMergePointRow,
  type MemberMergeUserFields,
  type MemberMergeWithdrawalStatusRow,
} from './member-merge.port';

const READ_TIMEOUT_MS = '5000ms';
const MEMBERSHIP_ROWS_MAX = 10;

function hasNullKey(
  storedNullKeys: string[] | null | undefined,
  key: string,
): boolean {
  return Array.isArray(storedNullKeys) && storedNullKeys.includes(key);
}

/**
 * Direct-`pg` Postgres implementation of {@link MemberMergePort} backed by
 * `users` (`0005`+`0055`), `conversions` (`0006`+`0055`), `withdraws`
 * (`0007`+`0055`), `withdraw_methods` (`0007`), `points` (`0003`),
 * `memberships` & `membership_tiers` (`0021`), and `user_admins` (`0019`).
 */
export class PostgresMemberMergeAdapter extends MemberMergePort {
  private readonly usersTable;
  private readonly conversionsTable;
  private readonly withdrawsTable;
  private readonly withdrawMethodsTable;
  private readonly pointsTable;
  private readonly membershipsTable;
  private readonly tiersTable;
  private readonly userAdminsTable;
  private readonly exec: PgQueryExecutor;
  private readonly poolExec: PgPoolExecutor | null;

  constructor(connection: PgConnection | PgPoolConnection, schema?: string) {
    super();
    this.usersTable = pgTable('users', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.withdrawsTable = pgTable('withdraws', schema);
    this.withdrawMethodsTable = pgTable('withdraw_methods', schema);
    this.pointsTable = pgTable('points', schema);
    this.membershipsTable = pgTable('memberships', schema);
    this.tiersTable = pgTable('membership_tiers', schema);
    this.userAdminsTable = pgTable('user_admins', schema);
    this.exec = toPgExecutor(connection);
    this.poolExec =
      typeof connection === 'object' &&
      connection !== null &&
      !('release' in connection) &&
      (('runWithStatementTimeout' in connection &&
        typeof connection.runWithStatementTimeout === 'function') ||
        ('connect' in connection && typeof connection.connect === 'function'))
        ? toPgPoolExecutor(connection as PgPoolConnection)
        : null;
  }

  private runWithTimeout<T>(
    fn: (tx: PgQueryExecutor) => Promise<T>,
  ): Promise<T> {
    return this.poolExec
      ? this.poolExec.runWithStatementTimeout(READ_TIMEOUT_MS, fn)
      : fn(this.exec);
  }

  async findMember(
    memberId: string,
    fields: MemberMergeUserFields,
  ): Promise<MemberMergeUserRow | null> {
    const id = requireObjectIdHex(memberId, 'memberId');
    return this.runWithTimeout(async (tx) => {
      if (fields === 'scope') {
        const row = await tx.queryOne<{
          id: string;
          market: string | null;
          stored_null_keys: string[] | null;
        }>(pgSql`
          SELECT id, market, stored_null_keys
          FROM ${this.usersTable}
          WHERE id = ${id}
          LIMIT 1
        `);
        if (!row) return null;
        const out: MemberMergeUserRow = { _id: new Types.ObjectId(row.id) };
        if (row.market !== null) out.market = row.market;
        else if (hasNullKey(row.stored_null_keys, 'market')) out.market = null;
        return out;
      }

      if (fields === 'kept_name') {
        const row = await tx.queryOne<{
          id: string;
          username: string | null;
          anonymized_at: string | null;
          market: string | null;
          stored_null_keys: string[] | null;
        }>(pgSql`
          SELECT
            id, username, ${utcCol('anonymized_at')}, market, stored_null_keys
          FROM ${this.usersTable}
          WHERE id = ${id}
          LIMIT 1
        `);
        if (!row) return null;
        const out: MemberMergeUserRow = { _id: new Types.ObjectId(row.id) };
        if (row.username !== null) out.username = row.username;
        else if (hasNullKey(row.stored_null_keys, 'username')) {
          out.username = null;
        }

        const anon = fromUtcIso(row.anonymized_at);
        if (anon !== undefined) out.anonymized_at = anon;
        else if (hasNullKey(row.stored_null_keys, 'anonymized_at')) {
          out.anonymized_at = null;
        }

        if (row.market !== null) out.market = row.market;
        else if (hasNullKey(row.stored_null_keys, 'market')) out.market = null;
        return out;
      }

      const row = await tx.queryOne<Record<string, unknown>>(pgSql`
        SELECT
          id,
          username,
          email,
          mobile,
          verified_phone_e164,
          id_firebase,
          provider,
          id_password,
          id_google,
          id_line,
          credit_score,
          wallet_frozen,
          ${utcCol('wallet_frozen_at')},
          wallet_frozen_by,
          disabled,
          market,
          ${utcCol('anonymized_at')},
          ${utcCol('deletion_requested_at')},
          ${utcCol('deletion_scheduled_for')},
          merged_into_user_id,
          ${utcCol('created_at')},
          created_at_kind,
          created_at_raw,
          stored_null_keys
        FROM ${this.usersTable}
        WHERE id = ${id}
        LIMIT 1
      `);
      if (!row) return null;
      const storedNulls = row.stored_null_keys as string[] | null | undefined;
      const out: MemberMergeUserRow = {
        _id: new Types.ObjectId(String(row.id)),
      };
      const copyScalar = (dbKey: string, outKey: string = dbKey) => {
        const val = row[dbKey];
        if (val !== null && val !== undefined) {
          (out as Record<string, unknown>)[outKey] = val;
        } else if (hasNullKey(storedNulls, outKey)) {
          (out as Record<string, unknown>)[outKey] = null;
        }
      };
      const copyDate = (dbKey: string, outKey: string = dbKey) => {
        const val = fromUtcIso(row[dbKey]);
        if (val !== undefined) {
          (out as Record<string, unknown>)[outKey] = val;
        } else if (hasNullKey(storedNulls, outKey)) {
          (out as Record<string, unknown>)[outKey] = null;
        }
      };

      copyScalar('username');
      copyScalar('email');
      copyScalar('mobile');
      copyScalar('verified_phone_e164');
      copyScalar('id_firebase');
      copyScalar('provider');
      copyScalar('id_password');
      copyScalar('id_google');
      copyScalar('id_line');
      if (row.credit_score !== null && row.credit_score !== undefined) {
        out.credit_score = Number(row.credit_score);
      } else if (hasNullKey(storedNulls, 'credit_score')) {
        out.credit_score = null;
      }
      copyScalar('wallet_frozen');
      copyDate('wallet_frozen_at');
      copyScalar('wallet_frozen_by');
      copyScalar('disabled');
      copyScalar('market');
      copyDate('anonymized_at');
      copyDate('deletion_requested_at');
      copyDate('deletion_scheduled_for');
      if (
        row.merged_into_user_id !== null &&
        row.merged_into_user_id !== undefined
      ) {
        out.merged_into_user_id = new Types.ObjectId(
          String(row.merged_into_user_id),
        );
      } else if (hasNullKey(storedNulls, 'merged_into_user_id')) {
        out.merged_into_user_id = null;
      }
      if (
        row.created_at_kind === 'null' ||
        hasNullKey(storedNulls, 'createdAt')
      ) {
        out.createdAt = null;
      } else if (
        row.created_at_kind === 'string' &&
        row.created_at_raw !== undefined
      ) {
        out.createdAt = row.created_at_raw;
      } else {
        const dt = fromUtcIso(row.created_at);
        if (dt !== undefined) out.createdAt = dt;
      }
      return out;
    });
  }

  async countConversions(memberId: string): Promise<number> {
    const idHex = requireObjectIdHex(memberId, 'memberId');
    const affSub1 = affSub1ForUserId(new Types.ObjectId(idHex));
    return this.runWithTimeout(async (tx) => {
      const row = await tx.queryOne<{ count: number }>(pgSql`
        SELECT COUNT(*)::int AS count
        FROM ${this.conversionsTable}
        WHERE (
          user_id = ${idHex}
          AND (
            user_id_kind IS NULL
            OR user_id_kind = 'objectid'
            OR (user_id_kind = 'string' AND COALESCE(user_id_raw #>> '{}', user_id) COLLATE "C" = ${idHex})
          )
        ) OR aff_sub1 COLLATE "C" = ${affSub1}
      `);
      return Number(row?.count ?? 0);
    });
  }

  async countInvitedFriends(memberId: string): Promise<number> {
    const idHex = requireObjectIdHex(memberId, 'memberId');
    return this.runWithTimeout(async (tx) => {
      const row = await tx.queryOne<{ count: number }>(pgSql`
        SELECT COUNT(*)::int AS count
        FROM ${this.usersTable}
        WHERE referred_by COLLATE "C" = ${idHex}
          AND (referred_by_kind IS NULL OR referred_by_kind = 'string')
      `);
      return Number(row?.count ?? 0);
    });
  }

  async withdrawalStatuses(
    memberId: string,
  ): Promise<MemberMergeWithdrawalStatusRow[]> {
    const idHex = requireObjectIdHex(memberId, 'memberId');
    return this.runWithTimeout(async (tx) => {
      const rows = await tx.query<{
        status: string | null;
        status_kind: string | null;
      }>(pgSql`
        SELECT status, status_kind
        FROM ${this.withdrawsTable}
        WHERE user_id = ${idHex}
          AND (
            user_id_kind IS NULL
            OR user_id_kind = 'objectid'
            OR (user_id_kind = 'string' AND COALESCE(user_id_raw #>> '{}', user_id) COLLATE "C" = ${idHex})
          )
      `);
      return rows.map((row) => {
        if (row.status_kind === 'absent') return {};
        if (row.status_kind === 'null' || row.status === null) {
          return { status: null };
        }
        return { status: row.status };
      });
    });
  }

  async countPayoutMethods(memberId: string): Promise<number> {
    const idHex = requireObjectIdHex(memberId, 'memberId');
    return this.runWithTimeout(async (tx) => {
      const row = await tx.queryOne<{ count: number }>(pgSql`
        SELECT COUNT(*)::int AS count
        FROM ${this.withdrawMethodsTable}
        WHERE user_id = ${idHex}
      `);
      return Number(row?.count ?? 0);
    });
  }

  async pointMovements(
    memberId: string,
    from: Date,
    before: Date,
  ): Promise<MemberMergePointRow[]> {
    const idHex = requireObjectIdHex(memberId, 'memberId');
    const fromIso = toIsoParam(from);
    const beforeIso = toIsoParam(before);
    return this.runWithTimeout(async (tx) => {
      const rows = await tx.query<{ type: string; point: number }>(pgSql`
        SELECT type, point
        FROM ${this.pointsTable}
        WHERE user_id COLLATE "C" = ${idHex}
          AND user_id_kind IN ('objectid', 'string')
          AND created_at >= ${fromIso}::timestamptz
          AND created_at < ${beforeIso}::timestamptz
      `);
      return rows.map((row) => ({
        type: row.type,
        point: Number(row.point),
      }));
    });
  }

  async memberships(memberId: string): Promise<MemberMergeMembershipRow[]> {
    const idHex = requireObjectIdHex(memberId, 'memberId');
    return this.runWithTimeout(async (tx) => {
      const rows = await tx.query<Record<string, unknown>>(pgSql`
        SELECT
          source,
          status,
          ${utcCol('end_date')},
          tier_id,
          provider_entitlement_id,
          provider_environment,
          provider_status,
          provider_store,
          will_renew,
          stored_null_keys,
          extra
        FROM ${this.membershipsTable}
        WHERE user_id = ${idHex}
        LIMIT ${MEMBERSHIP_ROWS_MAX}
      `);
      return rows.map((row) => {
        const storedNulls = row.stored_null_keys as string[] | null | undefined;
        const extra =
          row.extra && typeof row.extra === 'object'
            ? (row.extra as Record<string, unknown>)
            : {};
        const extraNulls = Array.isArray(extra.stored_null_keys)
          ? (extra.stored_null_keys as string[])
          : [];
        const out: MemberMergeMembershipRow = {};
        const copyScalar = (key: keyof MemberMergeMembershipRow) => {
          const val = row[key];
          if (val !== null && val !== undefined) {
            out[key] = val;
          } else if (
            hasNullKey(storedNulls, key) ||
            hasNullKey(extraNulls, key)
          ) {
            out[key] = null;
          }
        };
        copyScalar('source');
        copyScalar('status');
        const endDate = fromUtcIso(row.end_date);
        if (endDate !== undefined) out.end_date = endDate;
        else if (
          hasNullKey(storedNulls, 'end_date') ||
          hasNullKey(extraNulls, 'end_date')
        ) {
          out.end_date = null;
        }
        if (row.tier_id !== null && row.tier_id !== undefined) {
          out.tier_id = new Types.ObjectId(String(row.tier_id));
        } else if (
          hasNullKey(storedNulls, 'tier_id') ||
          hasNullKey(extraNulls, 'tier_id')
        ) {
          out.tier_id = null;
        }
        copyScalar('provider_entitlement_id');
        copyScalar('provider_environment');
        copyScalar('provider_status');
        copyScalar('provider_store');
        copyScalar('will_renew');
        return out;
      });
    });
  }

  async membershipTierName(tierId: string): Promise<{ name?: unknown } | null> {
    const idHex = requireObjectIdHex(tierId, 'tierId');
    return this.runWithTimeout(async (tx) => {
      const row = await tx.queryOne<{ name: string | null }>(pgSql`
        SELECT name
        FROM ${this.tiersTable}
        WHERE id = ${idHex}
        LIMIT 1
      `);
      if (!row) return null;
      return row.name !== null ? { name: row.name } : {};
    });
  }

  async adminUsername(adminId: string): Promise<{ username?: unknown } | null> {
    const idHex = requireObjectIdHex(adminId, 'adminId');
    return this.runWithTimeout(async (tx) => {
      const row = await tx.queryOne<{ username: string | null }>(pgSql`
        SELECT username
        FROM ${this.userAdminsTable}
        WHERE id = ${idHex}
        LIMIT 1
      `);
      if (!row) return null;
      return row.username !== null ? { username: row.username } : {};
    });
  }
}
