import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  pgDirectDuplicateIn,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import {
  isPostgresUniqueViolation,
  postgresDuplicateIn,
  postgresExecutorOf,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import type { MergedListRow } from 'src/user/merged-account';

import {
  AdminMemberErasurePort,
  type AccountDeletionStampUpdate,
  type ErasureStateRow,
} from './admin-member-erasure.port';

type ErasureStateSqlRow = {
  id: string;
  market: string | null;
  deletion_requested_at: Date | null;
  deletion_scheduled_for: Date | null;
  anonymized_at: Date | null;
  merged_into_user_id: string | null;
  merged_account_ids: string[] | null;
  deletion_follows_user_id: string | null;
};

type MergedListSqlRow = {
  id: string;
  merged_into_user_id: string | null;
  merged_account_ids: string[] | null;
  deletion_requested_at: Date | null;
  anonymized_at: Date | null;
};

function poisonAndThrowDuplicate(tx: TransactionToken, cause: unknown): never {
  pgDirectDuplicateIn(tx, cause);
  throw postgresDuplicateIn(tx, cause);
}

function mapErasureStateRow(row: ErasureStateSqlRow): ErasureStateRow {
  const mapped: ErasureStateRow = {
    _id: new Types.ObjectId(row.id),
    deletion_requested_at: row.deletion_requested_at,
    deletion_scheduled_for: row.deletion_scheduled_for,
    anonymized_at: row.anonymized_at,
  };
  if (row.market !== null) {
    mapped.market = row.market;
  }
  if (row.merged_into_user_id !== null) {
    mapped.merged_into_user_id = new Types.ObjectId(row.merged_into_user_id);
  }
  if (row.merged_account_ids !== null) {
    mapped.merged_account_ids = row.merged_account_ids.map(
      (id) => new Types.ObjectId(id),
    );
  }
  if (row.deletion_follows_user_id !== null) {
    mapped.deletion_follows_user_id = new Types.ObjectId(
      row.deletion_follows_user_id,
    );
  }
  return mapped;
}

function mapMergedListRow(row: MergedListSqlRow): MergedListRow {
  const mapped: MergedListRow = {
    _id: new Types.ObjectId(row.id),
  };
  if (row.merged_into_user_id !== null) {
    mapped.merged_into_user_id = new Types.ObjectId(row.merged_into_user_id);
  }
  if (row.merged_account_ids !== null) {
    mapped.merged_account_ids = row.merged_account_ids.map(
      (id) => new Types.ObjectId(id),
    );
  }
  if (row.deletion_requested_at !== null) {
    mapped.deletion_requested_at = row.deletion_requested_at;
  }
  if (row.anonymized_at !== null) {
    mapped.anonymized_at = row.anonymized_at;
  }
  return mapped;
}

/**
 * `AdminMemberErasurePort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `users` (`0005_core_users.sql`). Transactional writes use
 * `postgresExecutorOf` (supporting both `DirectPgTransactionAdapter` and
 * `PostgresTransactionAdapter`) and poison `tx` with `DuplicateKeyError` on
 * SQLSTATE `23505`.
 */
@Injectable()
export class PostgresAdminMemberErasureAdapter extends AdminMemberErasurePort {
  private readonly db: PgQueryExecutor;
  private readonly usersTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.usersTable = pgTable('users', schema);
  }

  async findMemberErasureState(
    userId: Types.ObjectId,
  ): Promise<ErasureStateRow | null> {
    const row = await this.db.queryOne<ErasureStateSqlRow>(
      pgSql`SELECT id, market, deletion_requested_at, deletion_scheduled_for,
                   anonymized_at, merged_into_user_id, merged_account_ids,
                   deletion_follows_user_id
            FROM ${this.usersTable}
            WHERE id = ${userId.toHexString()}
            LIMIT 1`,
    );
    return row ? mapErasureStateRow(row) : null;
  }

  async findMergedListRows(
    ids: readonly Types.ObjectId[],
  ): Promise<MergedListRow[]> {
    const hexIds = ids.map((id) => id.toHexString());
    const rows = await this.db.query<MergedListSqlRow>(
      pgSql`SELECT id, merged_into_user_id, merged_account_ids,
                   deletion_requested_at, anonymized_at
            FROM ${this.usersTable}
            WHERE id = ANY(${hexIds}::text[])`,
    );
    return rows.map(mapMergedListRow);
  }

  async stampDeletionRequest(
    tx: TransactionToken,
    userId: Types.ObjectId,
    update: AccountDeletionStampUpdate,
  ): Promise<boolean> {
    const exec = postgresExecutorOf(tx);
    try {
      const updated = await exec.queryOne<Record<string, unknown>>(
        pgSql`UPDATE ${this.usersTable}
              SET deletion_requested_at = ${update.deletion_requested_at.toISOString()}::timestamptz,
                  deletion_scheduled_for = ${update.deletion_scheduled_for.toISOString()}::timestamptz,
                  updated_at = now()
              WHERE id = ${userId.toHexString()}
                AND deletion_requested_at IS NULL
              RETURNING 1`,
      );
      return updated !== null;
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        poisonAndThrowDuplicate(tx, error);
      }
      throw error;
    }
  }

  async stampFollowerDeletions(
    tx: TransactionToken,
    keeperId: Types.ObjectId,
    followerIds: readonly string[],
    update: AccountDeletionStampUpdate,
  ): Promise<void> {
    const exec = postgresExecutorOf(tx);
    if (followerIds.length === 0) return;
    try {
      await exec.execute(
        pgSql`UPDATE ${this.usersTable}
              SET deletion_requested_at = ${update.deletion_requested_at.toISOString()}::timestamptz,
                  deletion_scheduled_for = ${update.deletion_scheduled_for.toISOString()}::timestamptz,
                  deletion_follows_user_id = ${keeperId.toHexString()},
                  updated_at = now()
              WHERE id = ANY(${[...followerIds]}::text[])
                AND deletion_requested_at IS NULL
                AND anonymized_at IS NULL`,
      );
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        poisonAndThrowDuplicate(tx, error);
      }
      throw error;
    }
  }

  async clearDeletionFollows(
    tx: TransactionToken,
    userId: Types.ObjectId,
    followsUserId: Types.ObjectId,
  ): Promise<boolean> {
    const exec = postgresExecutorOf(tx);
    try {
      const updated = await exec.queryOne<Record<string, unknown>>(
        pgSql`UPDATE ${this.usersTable}
              SET deletion_follows_user_id = NULL,
                  updated_at = now()
              WHERE id = ${userId.toHexString()}
                AND anonymized_at IS NULL
                AND deletion_follows_user_id = ${followsUserId.toHexString()}
              RETURNING 1`,
      );
      return updated !== null;
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        poisonAndThrowDuplicate(tx, error);
      }
      throw error;
    }
  }
}
