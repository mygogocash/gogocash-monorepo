import { Types } from 'mongoose';

import {
  isPgUniqueViolation,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  PG_INVITER_LINK_COLUMNS,
  pgInviterLink,
  pgStoredMergePointer,
  type PgInviterLinkRow,
} from 'src/user/pg-sql';
import type { InviterRow } from 'src/user/referral-chain';

import {
  fromUtcIso,
  newObjectIdHex,
  requireObjectIdHex,
  resolvePgExecutor,
  rethrowPgDuplicate,
  toIsoParam,
  utcCol,
} from '../admin-b2-pg.helpers';
import type {
  MemberMergeMembershipRow,
  MemberMergeUserRow,
} from './member-merge-facts';
import {
  MemberMergeBusyError,
  MemberMergeWritePort,
  type MemberMergeClaim,
  type MemberMergeFinish,
  type MemberMergeRecordRow,
  type MemberMergeScopeRow,
} from './member-merge-write.port';
import type { MemberMergeWithdrawalStatusRow } from './member-merge.port';

const LOCK_NOT_AVAILABLE = '55P03';
const MEMBERSHIP_ROWS_MAX = 10;

function hasNullKey(
  storedNullKeys: string[] | null | undefined,
  key: string,
): boolean {
  return Array.isArray(storedNullKeys) && storedNullKeys.includes(key);
}

function requireTxExecutor(connection: PgConnection, tx: TransactionToken) {
  if (!tx) {
    throw new Error('TransactionToken is required');
  }
  return resolvePgExecutor(connection, tx);
}

function mapRecordRow(row: Record<string, unknown>): MemberMergeRecordRow {
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(String(row.id)),
    merge_id: row.merge_id,
    status: row.status,
    kept_user_id: new Types.ObjectId(String(row.kept_user_id)),
    closed_user_id: new Types.ObjectId(String(row.closed_user_id)),
    merged_by_id: row.merged_by_id,
    merged_by_label: row.merged_by_label,
    reason: row.reason,
    started_at: fromUtcIso(row.started_at),
    moved: row.moved,
  };
  if (row.pictures !== null && row.pictures !== undefined) {
    out.pictures = row.pictures;
  }
  const mergedAt = fromUtcIso(row.merged_at);
  if (mergedAt !== undefined) out.merged_at = mergedAt;
  if (row.result !== null && row.result !== undefined) out.result = row.result;
  if (row.audit !== null && row.audit !== undefined) out.audit = row.audit;
  if (row.moved_ids !== null && row.moved_ids !== undefined) {
    out.moved_ids = row.moved_ids;
  }
  if (row.removed_ids !== null && row.removed_ids !== undefined) {
    out.removed_ids = row.removed_ids;
  }
  if (
    row.moved_ids_truncated !== null &&
    row.moved_ids_truncated !== undefined
  ) {
    out.moved_ids_truncated = row.moved_ids_truncated;
  }
  if (row.late_sweep_due !== null && row.late_sweep_due !== undefined) {
    out.late_sweep_due = row.late_sweep_due;
  }
  const leaseUntil = fromUtcIso(row.late_sweep_lease_until);
  if (leaseUntil !== undefined) out.late_sweep_lease_until = leaseUntil;
  if (
    row.late_sweep_lease_token !== null &&
    row.late_sweep_lease_token !== undefined
  ) {
    out.late_sweep_lease_token = row.late_sweep_lease_token;
  }
  if (
    row.late_sweep_attempts !== null &&
    row.late_sweep_attempts !== undefined
  ) {
    out.late_sweep_attempts = Number(row.late_sweep_attempts);
  }
  if (row.late_sweep_moved !== null && row.late_sweep_moved !== undefined) {
    out.late_sweep_moved = Number(row.late_sweep_moved);
  }
  if (
    row.late_sweep_last_error !== null &&
    row.late_sweep_last_error !== undefined
  ) {
    out.late_sweep_last_error = row.late_sweep_last_error;
  }
  const clearedAt = fromUtcIso(row.late_sweep_cleared_at);
  if (clearedAt !== undefined) out.late_sweep_cleared_at = clearedAt;
  return out as unknown as MemberMergeRecordRow;
}

/**
 * Direct-`pg` Postgres implementation of {@link MemberMergeWritePort} backed
 * by `users` + `user_mycashback_links` (`0005`+`0055`+`0056`), `member_merges`
 * (`0053`), `withdraws` (`0007`+`0055`), and `memberships` (`0021`).
 */
export class PostgresMemberMergeWriteAdapter extends MemberMergeWritePort {
  private readonly usersTable;
  private readonly mycashbackLinksTable;
  private readonly mergesTable;
  private readonly withdrawsTable;
  private readonly membershipsTable;
  private readonly connection: PgConnection;
  private readonly exec: PgQueryExecutor;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.connection = connection;
    this.usersTable = pgTable('users', schema);
    this.mycashbackLinksTable = pgTable('user_mycashback_links', schema);
    this.mergesTable = pgTable('member_merges', schema);
    this.withdrawsTable = pgTable('withdraws', schema);
    this.membershipsTable = pgTable('memberships', schema);
    this.exec = toPgExecutor(connection);
  }

  async ensureRecordIndexes(): Promise<void> {
    await this.exec.execute(pgSql`
      CREATE UNIQUE INDEX IF NOT EXISTS uniq_member_merges_merge_id
      ON ${this.mergesTable} (merge_id)
    `);
  }

  async findRecord(mergeId: string): Promise<MemberMergeRecordRow | null> {
    const row = await this.exec.queryOne<Record<string, unknown>>(pgSql`
      SELECT
        id, merge_id, status, kept_user_id, closed_user_id,
        merged_by_id, merged_by_label, reason, pictures,
        ${utcCol('started_at')}, ${utcCol('merged_at')},
        moved, result, audit, moved_ids, removed_ids, moved_ids_truncated,
        late_sweep_due, ${utcCol('late_sweep_lease_until')},
        late_sweep_lease_token, late_sweep_attempts, late_sweep_moved,
        late_sweep_last_error, ${utcCol('late_sweep_cleared_at')}
      FROM ${this.mergesTable}
      WHERE merge_id = ${mergeId}
      LIMIT 1
    `);
    return row ? mapRecordRow(row) : null;
  }

  async replayScopeRows(
    keptId: string,
    closedId: string,
  ): Promise<MemberMergeScopeRow[]> {
    const kept = requireObjectIdHex(keptId, 'keptId');
    const closed = requireObjectIdHex(closedId, 'closedId');
    const rows = await this.exec.query<{
      id: string;
      market: string | null;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT id, market, stored_null_keys
      FROM ${this.usersTable}
      WHERE id = ANY(${[kept, closed]}::text[])
    `);
    return rows.map((row) => {
      const out: MemberMergeScopeRow = { _id: new Types.ObjectId(row.id) };
      if (row.market !== null) out.market = row.market;
      else if (hasNullKey(row.stored_null_keys, 'market')) out.market = null;
      return out;
    });
  }

  async claimRecord(
    tx: TransactionToken,
    claim: MemberMergeClaim,
  ): Promise<string> {
    const exec = requireTxExecutor(this.connection, tx);
    const kept = requireObjectIdHex(claim.keptId, 'keptId');
    const closed = requireObjectIdHex(claim.closedId, 'closedId');

    const lockRow = await exec.queryOne<{ acquired: boolean }>(pgSql`
      SELECT pg_try_advisory_xact_lock(
        hashtext('member_merge_claim:' || ${claim.mergeId})
      ) AS acquired
    `);
    if (!lockRow?.acquired) {
      throw new MemberMergeBusyError('merge_record');
    }

    const id = newObjectIdHex();
    const nowIso = toIsoParam(new Date());
    try {
      await exec.execute(pgSql`
        INSERT INTO ${this.mergesTable} (
          id, merge_id, status, kept_user_id, closed_user_id,
          merged_by_id, merged_by_label, reason, pictures,
          started_at, moved, created_at, updated_at
        )
        VALUES (
          ${id},
          ${claim.mergeId},
          'running',
          ${kept},
          ${closed},
          ${claim.mergedById},
          ${claim.mergedByLabel},
          ${claim.reason},
          ${JSON.stringify(claim.pictures)}::jsonb,
          ${toIsoParam(claim.startedAt)}::timestamptz,
          ${JSON.stringify(claim.moved)}::jsonb,
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz
        )
      `);
      return id;
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        rethrowPgDuplicate(tx, error);
      }
      throw error;
    }
  }

  async lockMember(
    tx: TransactionToken,
    memberId: string,
  ): Promise<MemberMergeUserRow | null> {
    const exec = requireTxExecutor(this.connection, tx);
    const id = requireObjectIdHex(memberId, 'memberId');

    let locked: { id: string } | null;
    try {
      locked = await exec.queryOne<{ id: string }>(pgSql`
        SELECT id
        FROM ${this.usersTable}
        WHERE id = ${id}
        FOR UPDATE NOWAIT
      `);
    } catch (error) {
      if (sqlStateOf(error) === LOCK_NOT_AVAILABLE) {
        throw new MemberMergeBusyError('member');
      }
      throw error;
    }
    if (!locked) return null;

    const nowIso = toIsoParam(new Date());
    const row = await exec.queryOne<Record<string, unknown>>(pgSql`
      UPDATE ${this.usersTable}
      SET withdraw_lock_seq = COALESCE(withdraw_lock_seq, 0) + 1,
          quest_task_award_lock_seq = COALESCE(quest_task_award_lock_seq, 0) + 1,
          updated_at = ${nowIso}::timestamptz
      WHERE id = ${id}
      RETURNING
        id,
        username,
        market,
        wallet_frozen,
        disabled,
        ${utcCol('anonymized_at')},
        ${utcCol('deletion_requested_at')},
        ${utcCol('deletion_scheduled_for')},
        merged_into_user_id,
        merged_into_user_id_raw,
        mycashback_linked_ids_kind,
        stored_null_keys
    `);
    if (!row) return null;

    const links = await exec.query<{ mycashback_id: string }>(pgSql`
      SELECT mycashback_id
      FROM ${this.mycashbackLinksTable}
      WHERE user_id = ${id}
      ORDER BY array_index ASC
    `);

    const storedNulls = row.stored_null_keys as string[] | null | undefined;
    const out: Record<string, unknown> = {
      _id: new Types.ObjectId(String(row.id)),
    };
    const copyScalar = (key: string) => {
      const val = row[key];
      if (val !== null && val !== undefined) out[key] = val;
      else if (hasNullKey(storedNulls, key)) out[key] = null;
    };
    const copyDate = (key: string) => {
      const val = fromUtcIso(row[key]);
      if (val !== undefined) out[key] = val;
      else if (hasNullKey(storedNulls, key)) out[key] = null;
    };

    copyScalar('username');
    copyScalar('market');
    copyScalar('wallet_frozen');
    copyScalar('disabled');
    copyDate('anonymized_at');
    copyDate('deletion_requested_at');
    copyDate('deletion_scheduled_for');
    // The pointer as MongoDB stored it, the raw column included, so the
    // re-check refuses a merge pointer that is not an id instead of reading
    // the member as "not merged" (#9101).
    Object.assign(
      out,
      pgStoredMergePointer({
        merged_into_user_id: row.merged_into_user_id as string | null,
        merged_into_user_id_raw: row.merged_into_user_id_raw,
        stored_null_keys: storedNulls ?? null,
      }),
    );

    if (links.length > 0) {
      out.mycashback_linked_ids = links.map(
        (l) => new Types.ObjectId(l.mycashback_id),
      );
    } else if (row.mycashback_linked_ids_kind === 'null') {
      out.mycashback_linked_ids = null;
    } else if (row.mycashback_linked_ids_kind !== 'absent') {
      out.mycashback_linked_ids = [];
    }

    return out as MemberMergeUserRow;
  }

  async withdrawalStatusesIn(
    tx: TransactionToken,
    memberId: string,
  ): Promise<MemberMergeWithdrawalStatusRow[]> {
    const exec = requireTxExecutor(this.connection, tx);
    const idHex = requireObjectIdHex(memberId, 'memberId');
    const rows = await exec.query<{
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
  }

  async membershipsIn(
    tx: TransactionToken,
    memberId: string,
  ): Promise<MemberMergeMembershipRow[]> {
    const exec = requireTxExecutor(this.connection, tx);
    const idHex = requireObjectIdHex(memberId, 'memberId');
    const rows = await exec.query<Record<string, unknown>>(pgSql`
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
  }

  async keptNameRowIn(
    tx: TransactionToken,
    keptId: string,
  ): Promise<MemberMergeUserRow | null> {
    const exec = requireTxExecutor(this.connection, tx);
    const id = requireObjectIdHex(keptId, 'keptId');
    const row = await exec.queryOne<{
      id: string;
      username: string | null;
      anonymized_at: string | null;
      market: string | null;
      stored_null_keys: string[] | null;
    }>(pgSql`
      SELECT id, username, ${utcCol('anonymized_at')}, market, stored_null_keys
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

  async inviterRowIn(
    tx: TransactionToken,
    memberId: string,
  ): Promise<InviterRow | null> {
    const exec = requireTxExecutor(this.connection, tx);
    const id = requireObjectIdHex(memberId, 'memberId');
    // The columns and mapping of every inviter-chain read on PostgreSQL
    // (`pgInviterLink`): a pointer the import kept raw comes back as stored,
    // so the walk refuses it.
    const row = await exec.queryOne<PgInviterLinkRow>(pgSql`
      SELECT ${PG_INVITER_LINK_COLUMNS}
      FROM ${this.usersTable}
      WHERE id = ${id}
      LIMIT 1
    `);
    return row ? pgInviterLink(row) : null;
  }

  async pointClosedAtKept(
    tx: TransactionToken,
    keptId: string,
    closedId: string,
    now: Date,
  ): Promise<'pointed' | 'stale'> {
    const exec = requireTxExecutor(this.connection, tx);
    const kept = requireObjectIdHex(keptId, 'keptId');
    const closed = requireObjectIdHex(closedId, 'closedId');
    const nowIso = toIsoParam(new Date());
    // Only where neither column holds a pointer: one kept raw (a value that
    // is not an id) is still a merge (#9101). A JSON null there reads as no
    // pointer, as `lockMember`'s row mapping reads it.
    const count = await exec.execute(pgSql`
      UPDATE ${this.usersTable}
      SET merged_into_user_id = ${kept},
          sessions_revoked_at = ${toIsoParam(now)}::timestamptz,
          session_version = COALESCE(session_version, 0) + 1,
          stored_null_keys = NULLIF(
            array_remove(stored_null_keys, 'merged_into_user_id'),
            ARRAY[]::text[]
          ),
          updated_at = ${nowIso}::timestamptz
      WHERE id = ${closed}
        AND merged_into_user_id IS NULL
        AND COALESCE(jsonb_typeof(merged_into_user_id_raw), 'null') = 'null'
    `);
    return count === 1 ? 'pointed' : 'stale';
  }

  async listClosedOnKept(
    tx: TransactionToken,
    keptId: string,
    closedId: string,
  ): Promise<'listed' | 'missing'> {
    const exec = requireTxExecutor(this.connection, tx);
    const kept = requireObjectIdHex(keptId, 'keptId');
    const closed = requireObjectIdHex(closedId, 'closedId');
    const nowIso = toIsoParam(new Date());
    const count = await exec.execute(pgSql`
      UPDATE ${this.usersTable}
      SET merged_account_ids = CASE
            WHEN merged_account_ids IS NULL THEN ARRAY[${closed}]::text[]
            WHEN ${closed} = ANY(merged_account_ids) THEN merged_account_ids
            ELSE array_append(merged_account_ids, ${closed})
          END,
          updated_at = ${nowIso}::timestamptz
      WHERE id = ${kept}
    `);
    return count === 1 ? 'listed' : 'missing';
  }

  async finishRecord(
    tx: TransactionToken,
    recordId: string,
    finish: MemberMergeFinish,
  ): Promise<'done' | 'stale'> {
    const exec = requireTxExecutor(this.connection, tx);
    const id = requireObjectIdHex(recordId, 'recordId');
    const nowIso = toIsoParam(new Date());
    const count = await exec.execute(pgSql`
      UPDATE ${this.mergesTable}
      SET status = 'done',
          merged_at = ${toIsoParam(finish.mergedAt)}::timestamptz,
          moved = ${JSON.stringify(finish.moved)}::jsonb,
          result = ${JSON.stringify(finish.result)}::jsonb,
          audit = ${JSON.stringify(finish.audit)}::jsonb,
          moved_ids = ${JSON.stringify(finish.movedIds)}::jsonb,
          removed_ids = ${JSON.stringify(finish.removedIds)}::jsonb,
          moved_ids_truncated = ${finish.movedIdsTruncated}::text[],
          late_sweep_due = true,
          updated_at = ${nowIso}::timestamptz
      WHERE id = ${id}
        AND status = 'running'
    `);
    return count === 1 ? 'done' : 'stale';
  }
}
