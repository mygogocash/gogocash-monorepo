import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import { currentWriteFence } from 'src/common/scheduler-lock/scheduler-fence';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { closurePayoutKeyPrefixBounds } from './account-closure-payout';
import { isReleasedWithdrawStatus } from './withdraw-status';
import {
  AccountClosurePayoutPort,
  type AccountClosureFiledPayout,
  type AccountClosureMember,
  type AccountClosurePayoutHalf,
  type AccountClosurePayoutUnderReject,
  type AccountClosureSavedMethod,
} from './account-closure-payout.port';

type ClosureMemberSqlRow = {
  id: string;
  market: string | null;
  wallet_frozen: boolean | null;
  anonymized_at_utc: string | null;
  deletion_requested_at_utc: string | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

type SavedMethodSqlRow = {
  id: string;
  account_no: string;
  account_name: string;
  bank_name: string;
  bank_code: string;
  is_default: boolean | null;
  user_id: string;
  user_id_kind: string | null;
  user_id_raw: unknown;
  needs_update_at_utc: string | null;
  needs_update_reason: string | null;
  created_at_utc: string | null;
  updated_at_utc: string | null;
  stored_null_keys: string[] | null;
  stored_absent_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

type OwnerSqlRow = {
  user_id: string;
  user_id_kind: string | null;
  user_id_raw: unknown;
};

type FiledPayoutSqlRow = {
  id: string;
  idempotency_key: string | null;
  status: string;
  status_kind: string | null;
  status_raw: unknown;
  stored_absent_keys: string[] | null;
};

type PayoutUnderRejectSqlRow = {
  id: string;
  idempotency_key: string | null;
  status: string;
  status_kind: string | null;
  status_raw: unknown;
  coupon_id: string | null;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

type HalfSqlRow = {
  id: string;
  status: string;
  status_kind: string | null;
  status_raw: unknown;
  stored_absent_keys: string[] | null;
};

function mapClosureMember(row: ClosureMemberSqlRow): AccountClosureMember {
  const nullKeys = new Set(row.stored_null_keys ?? []);
  const raw =
    row.extra?.__raw && typeof row.extra.__raw === 'object'
      ? (row.extra.__raw as Record<string, unknown>)
      : null;

  const out: AccountClosureMember = {
    _id: new Types.ObjectId(row.id),
  };

  if (raw && 'market' in raw) {
    out.market = raw.market;
  } else if (row.market !== null) {
    out.market = row.market;
  } else if (nullKeys.has('market')) {
    out.market = null;
  }

  if (raw && 'wallet_frozen' in raw) {
    out.wallet_frozen = raw.wallet_frozen;
  } else if (row.wallet_frozen !== null) {
    out.wallet_frozen = row.wallet_frozen;
  } else if (nullKeys.has('wallet_frozen')) {
    out.wallet_frozen = null;
  }

  if (raw && 'anonymized_at' in raw) {
    out.anonymized_at = raw.anonymized_at;
  } else if (row.anonymized_at_utc !== null) {
    out.anonymized_at = new Date(row.anonymized_at_utc);
  } else if (nullKeys.has('anonymized_at')) {
    out.anonymized_at = null;
  }

  if (raw && 'deletion_requested_at' in raw) {
    out.deletion_requested_at = raw.deletion_requested_at;
  } else if (row.deletion_requested_at_utc !== null) {
    out.deletion_requested_at = new Date(row.deletion_requested_at_utc);
  } else if (nullKeys.has('deletion_requested_at')) {
    out.deletion_requested_at = null;
  }

  return out;
}

function mapSavedMethod(row: SavedMethodSqlRow): AccountClosureSavedMethod {
  const nullKeys = new Set(row.stored_null_keys ?? []);
  const absentKeys = new Set(row.stored_absent_keys ?? []);
  const extra = row.extra ?? {};
  const raw =
    extra.__raw && typeof extra.__raw === 'object'
      ? (extra.__raw as Record<string, unknown>)
      : null;

  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };

  for (const [k, v] of Object.entries(extra)) {
    if (k === '__raw') continue;
    out[k] = v;
  }

  if (!absentKeys.has('user_id')) {
    if (row.user_id_kind === 'text') {
      out.user_id = row.user_id;
    } else if (row.user_id_kind !== null && row.user_id_raw !== null) {
      out.user_id = row.user_id_raw;
    } else {
      out.user_id = new Types.ObjectId(row.user_id);
    }
  }

  if (!absentKeys.has('account_no')) {
    out.account_no =
      raw && 'account_no' in raw ? raw.account_no : row.account_no;
  }
  if (!absentKeys.has('account_name')) {
    out.account_name = row.account_name;
  }
  if (!absentKeys.has('bank_name')) {
    out.bank_name = row.bank_name;
  }
  if (!absentKeys.has('bank_code')) {
    out.bank_code = row.bank_code;
  }
  if (!absentKeys.has('is_default')) {
    if (raw && 'is_default' in raw) {
      out.is_default = raw.is_default;
    } else if (row.is_default !== null) {
      out.is_default = row.is_default;
    } else if (nullKeys.has('is_default')) {
      out.is_default = null;
    }
  }
  if (!absentKeys.has('needs_update_at')) {
    if (row.needs_update_at_utc !== null) {
      out.needs_update_at = new Date(row.needs_update_at_utc);
    } else if (nullKeys.has('needs_update_at')) {
      out.needs_update_at = null;
    }
  }
  if (!absentKeys.has('needs_update_reason')) {
    if (row.needs_update_reason !== null) {
      out.needs_update_reason = row.needs_update_reason;
    } else if (nullKeys.has('needs_update_reason')) {
      out.needs_update_reason = null;
    }
  }
  if (!absentKeys.has('createdAt')) {
    if (raw && 'createdAt' in raw) {
      out.createdAt = raw.createdAt;
    } else if (row.created_at_utc !== null) {
      out.createdAt = new Date(row.created_at_utc);
    } else if (nullKeys.has('createdAt')) {
      out.createdAt = null;
    }
  }
  if (!absentKeys.has('updatedAt')) {
    if (raw && 'updatedAt' in raw) {
      out.updatedAt = raw.updatedAt;
    } else if (row.updated_at_utc !== null) {
      out.updatedAt = new Date(row.updated_at_utc);
    } else if (nullKeys.has('updatedAt')) {
      out.updatedAt = null;
    }
  }

  return out;
}

/**
 * `AccountClosurePayoutPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `users` (`0005`/`0043`/`0055`), `withdraws` (`0007`/`0055`/`0059`),
 * and `withdraw_methods` (`0007`/`0059`).
 */
@Injectable()
export class PostgresAccountClosurePayoutAdapter extends AccountClosurePayoutPort {
  private readonly db: PgQueryExecutor;
  private readonly usersTable: PgRawSql;
  private readonly withdrawsTable: PgRawSql;
  private readonly methodsTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.usersTable = pgTable('users', schema);
    this.withdrawsTable = pgTable('withdraws', schema);
    this.methodsTable = pgTable('withdraw_methods', schema);
  }

  async closureMember(
    userId: Types.ObjectId,
  ): Promise<AccountClosureMember | null> {
    const row = await this.db.queryOne<ClosureMemberSqlRow>(
      pgSql`SELECT
              id,
              market,
              wallet_frozen,
              to_char(anonymized_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS anonymized_at_utc,
              to_char(deletion_requested_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS deletion_requested_at_utc,
              stored_null_keys,
              extra
            FROM ${this.usersTable}
            WHERE id = ${userId.toHexString()}`,
    );
    return row ? mapClosureMember(row) : null;
  }

  async filedClosurePayouts(
    ownerId: Types.ObjectId,
    idempotencyKey: string,
  ): Promise<AccountClosureFiledPayout[]> {
    const { lower, upper } = closurePayoutKeyPrefixBounds(idempotencyKey);
    const rows = await this.db.query<FiledPayoutSqlRow>(
      pgSql`SELECT
              id,
              idempotency_key,
              status,
              status_kind,
              status_raw,
              stored_absent_keys
            FROM ${this.withdrawsTable}
            WHERE user_id = ${ownerId.toHexString()}
              AND COALESCE(user_id_kind, 'objectid') = 'objectid'
              AND idempotency_key > ''
              AND (
                idempotency_key = ${idempotencyKey}
                OR (
                  idempotency_key COLLATE "C" >= ${lower}
                  AND idempotency_key COLLATE "C" < ${upper}
                )
              )
            ORDER BY id COLLATE "C" ASC`,
    );
    const parents = rows.map((row) => {
      const absentKeys = new Set(row.stored_absent_keys ?? []);
      const out: AccountClosureFiledPayout = {
        _id: new Types.ObjectId(row.id),
      };
      if (!absentKeys.has('idempotency_key') && row.idempotency_key !== null) {
        out.idempotency_key = row.idempotency_key;
      }
      if (!absentKeys.has('status')) {
        out.status = row.status_kind === 'raw' ? row.status_raw : row.status;
      }
      return out;
    });
    if (
      parents.length === 0 ||
      parents.some((row) => !isReleasedWithdrawStatus(row.status))
    ) {
      return parents;
    }
    const parentIds = rows.map((row) => row.id);
    const companions = await this.db.query<FiledPayoutSqlRow>(
      pgSql`SELECT
              id,
              idempotency_key,
              status,
              status_kind,
              status_raw,
              stored_absent_keys
            FROM ${this.withdrawsTable}
            WHERE user_id = ${ownerId.toHexString()}
              AND COALESCE(user_id_kind, 'objectid') = 'objectid'
              AND parent_withdraw_id = ANY(${parentIds}::text[])
              AND COALESCE(parent_withdraw_id_kind, 'objectid') = 'objectid'
              AND mycashback_voided_at IS NULL
            ORDER BY id COLLATE "C" ASC`,
    );
    const blockingCompanions: AccountClosureFiledPayout[] = [];
    for (const row of companions) {
      const absentKeys = new Set(row.stored_absent_keys ?? []);
      const storedStatus = absentKeys.has('status')
        ? undefined
        : row.status_kind === 'raw'
          ? row.status_raw
          : row.status;
      if (!isReleasedWithdrawStatus(storedStatus)) {
        const out: AccountClosureFiledPayout = {
          _id: new Types.ObjectId(row.id),
        };
        if (!absentKeys.has('status')) {
          out.status = storedStatus;
        }
        blockingCompanions.push(out);
      }
    }
    return blockingCompanions.length > 0
      ? [...parents, ...blockingCompanions]
      : parents;
  }

  async savedMethods(
    ownerId: Types.ObjectId,
  ): Promise<AccountClosureSavedMethod[]> {
    const rows = await this.db.query<SavedMethodSqlRow>(
      pgSql`SELECT
              id,
              account_no,
              account_name,
              bank_name,
              bank_code,
              is_default,
              user_id,
              user_id_kind,
              user_id_raw,
              to_char(needs_update_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS needs_update_at_utc,
              needs_update_reason,
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
              to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc,
              stored_null_keys,
              stored_absent_keys,
              extra
            FROM ${this.methodsTable}
            WHERE user_id = ${ownerId.toHexString()}
              AND COALESCE(user_id_kind, 'objectid') = 'objectid'
            ORDER BY id COLLATE "C" ASC`,
    );
    return rows.map(mapSavedMethod);
  }

  async closurePayoutOwnersInStatuses(
    idempotencyKey: string,
    statuses: readonly string[],
  ): Promise<unknown[]> {
    if (statuses.length === 0) return [];
    const { lower, upper } = closurePayoutKeyPrefixBounds(idempotencyKey);
    const rows = await this.db.query<OwnerSqlRow>(
      pgSql`SELECT DISTINCT
              user_id,
              COALESCE(user_id_kind, 'objectid') AS user_id_kind,
              user_id_raw
            FROM ${this.withdrawsTable}
            WHERE idempotency_key > ''
              AND (
                idempotency_key = ${idempotencyKey}
                OR (
                  idempotency_key COLLATE "C" >= ${lower}
                  AND idempotency_key COLLATE "C" < ${upper}
                )
              )
              AND status = ANY(${[...statuses]}::text[])
              AND COALESCE(status_kind, 'string') = 'string'`,
    );
    return rows.map((row) => {
      if (row.user_id_kind === 'text') return row.user_id;
      if (row.user_id_kind !== 'objectid' && row.user_id_raw !== null) {
        return row.user_id_raw;
      }
      return new Types.ObjectId(row.user_id);
    });
  }

  async membersWithNoDeletion(
    memberIds: readonly Types.ObjectId[],
  ): Promise<Array<{ _id: unknown }>> {
    if (memberIds.length === 0) return [];
    const hexIds = memberIds.map((id) => id.toHexString());
    const rows = await this.db.query<{ id: string }>(
      pgSql`SELECT id
            FROM ${this.usersTable}
            WHERE id = ANY(${hexIds}::text[])
              AND deletion_requested_at IS NULL
              AND anonymized_at IS NULL`,
    );
    return rows.map((row) => ({ _id: new Types.ObjectId(row.id) }));
  }

  async assertWriteFence(tx: TransactionToken): Promise<void> {
    await currentWriteFence()?.assertInSession(tx as never);
  }

  async closurePayoutsInTransaction(
    tx: TransactionToken,
    ownerId: Types.ObjectId,
    idempotencyKey: string,
  ): Promise<AccountClosurePayoutUnderReject[]> {
    const exec = postgresExecutorOf(tx);
    const { lower, upper } = closurePayoutKeyPrefixBounds(idempotencyKey);
    const rows = await exec.query<PayoutUnderRejectSqlRow>(
      pgSql`SELECT
              id,
              idempotency_key,
              status,
              status_kind,
              status_raw,
              coupon_id,
              stored_absent_keys,
              stored_null_keys,
              extra
            FROM ${this.withdrawsTable}
            WHERE user_id = ${ownerId.toHexString()}
              AND COALESCE(user_id_kind, 'objectid') = 'objectid'
              AND idempotency_key > ''
              AND (
                idempotency_key = ${idempotencyKey}
                OR (
                  idempotency_key COLLATE "C" >= ${lower}
                  AND idempotency_key COLLATE "C" < ${upper}
                )
              )
            ORDER BY id COLLATE "C" ASC`,
    );
    return rows.map((row) => {
      const absentKeys = new Set(row.stored_absent_keys ?? []);
      const nullKeys = new Set(row.stored_null_keys ?? []);
      const raw =
        row.extra?.__raw && typeof row.extra.__raw === 'object'
          ? (row.extra.__raw as Record<string, unknown>)
          : null;
      const out: AccountClosurePayoutUnderReject = {
        _id: new Types.ObjectId(row.id),
      };
      if (!absentKeys.has('idempotency_key') && row.idempotency_key !== null) {
        out.idempotency_key = row.idempotency_key;
      }
      if (!absentKeys.has('status')) {
        if (row.status_kind === 'raw') {
          out.status = row.status_raw;
        } else {
          out.status = row.status;
        }
      }
      if (!absentKeys.has('coupon_id')) {
        if (raw && 'coupon_id' in raw) {
          out.coupon_id = raw.coupon_id;
        } else if (row.coupon_id !== null) {
          out.coupon_id = /^[0-9a-f]{24}$/.test(row.coupon_id)
            ? new Types.ObjectId(row.coupon_id)
            : row.coupon_id;
        } else if (nullKeys.has('coupon_id')) {
          out.coupon_id = null;
        }
      }
      return out;
    });
  }

  async lockMemberWithNoDeletion(
    tx: TransactionToken,
    memberId: Types.ObjectId,
  ): Promise<{ _id: unknown } | null> {
    const exec = postgresExecutorOf(tx);
    const nowIso = new Date().toISOString();
    const row = await exec.queryOne<{ id: string }>(
      pgSql`UPDATE ${this.usersTable}
            SET withdraw_lock_seq = CASE
                  WHEN 'withdraw_lock_seq' = ANY(COALESCE(stored_null_keys, '{}'::text[]))
                    THEN (1 / (LENGTH(id) - LENGTH(id)))::bigint
                  ELSE COALESCE(withdraw_lock_seq, 0) + 1
                END,
                updated_at = ${nowIso}::timestamptz
            WHERE id = ${memberId.toHexString()}
              AND deletion_requested_at IS NULL
              AND anonymized_at IS NULL
            RETURNING id`,
    );
    return row ? { _id: new Types.ObjectId(row.id) } : null;
  }

  async rejectClosurePayoutInStatus(
    tx: TransactionToken,
    payoutId: Types.ObjectId,
    storedStatus: unknown,
    reason: string,
  ): Promise<boolean> {
    const exec = postgresExecutorOf(tx);
    if (typeof storedStatus !== 'string') return false;
    const nowIso = new Date().toISOString();
    const row = await exec.queryOne<{ id: string }>(
      pgSql`UPDATE ${this.withdrawsTable}
            SET status = 'rejected',
                status_kind = NULL,
                status_raw = NULL,
                rejection_reason = ${reason},
                updated_at = ${nowIso}::timestamptz,
                stored_absent_keys = NULLIF(
                  ARRAY(
                    SELECT elem
                    FROM unnest(COALESCE(stored_absent_keys, '{}'::text[])) AS elem
                    WHERE elem NOT IN ('status', 'rejection_reason')
                  ),
                  '{}'::text[]
                )
            WHERE id = ${payoutId.toHexString()}
              AND status = ${storedStatus}
              AND COALESCE(status_kind, 'string') = 'string'
              AND NOT ('status' = ANY(COALESCE(stored_absent_keys, '{}'::text[])))
            RETURNING id`,
    );
    return row !== null;
  }

  async liveHalvesOf(
    tx: TransactionToken,
    payoutId: Types.ObjectId,
  ): Promise<AccountClosurePayoutHalf[]> {
    const exec = postgresExecutorOf(tx);
    const rows = await exec.query<HalfSqlRow>(
      pgSql`SELECT
              id,
              status,
              status_kind,
              status_raw,
              stored_absent_keys
            FROM ${this.withdrawsTable}
            WHERE parent_withdraw_id = ${payoutId.toHexString()}
              AND COALESCE(parent_withdraw_id_kind, 'objectid') = 'objectid'
              AND mycashback_voided_at IS NULL
            ORDER BY id COLLATE "C" ASC`,
    );
    return rows.map((row) => {
      const absentKeys = new Set(row.stored_absent_keys ?? []);
      const out: AccountClosurePayoutHalf = {
        _id: new Types.ObjectId(row.id),
      };
      if (!absentKeys.has('status')) {
        out.status = row.status_kind === 'raw' ? row.status_raw : row.status;
      }
      return out;
    });
  }

  async rejectLiveHalvesInStatus(
    tx: TransactionToken,
    payoutId: Types.ObjectId,
    storedStatus: unknown,
  ): Promise<number> {
    const exec = postgresExecutorOf(tx);
    if (typeof storedStatus !== 'string') return 0;
    const nowIso = new Date().toISOString();
    const rows = await exec.query<{ id: string }>(
      pgSql`UPDATE ${this.withdrawsTable}
            SET status = 'rejected',
                status_kind = NULL,
                status_raw = NULL,
                updated_at = ${nowIso}::timestamptz,
                stored_absent_keys = NULLIF(
                  ARRAY(
                    SELECT elem
                    FROM unnest(COALESCE(stored_absent_keys, '{}'::text[])) AS elem
                    WHERE elem <> 'status'
                  ),
                  '{}'::text[]
                )
            WHERE parent_withdraw_id = ${payoutId.toHexString()}
              AND COALESCE(parent_withdraw_id_kind, 'objectid') = 'objectid'
              AND mycashback_voided_at IS NULL
              AND status = ${storedStatus}
              AND COALESCE(status_kind, 'string') = 'string'
              AND NOT ('status' = ANY(COALESCE(stored_absent_keys, '{}'::text[])))
            RETURNING id`,
    );
    return rows.length;
  }
}
