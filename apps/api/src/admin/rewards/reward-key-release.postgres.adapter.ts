import { randomBytes } from 'node:crypto';

import { Types, type ClientSession } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  isPgUniqueViolation,
  pgDirectDuplicateIn,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import {
  postgresDuplicateIn,
  postgresExecutorOf,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  RewardKeyReleasePort,
  type RewardKeyRefusalHolder,
  type RewardKeyRefusalRecord,
  type RewardKeyRefusalRow,
  type RewardKeyReleaseRecord,
} from './reward-key-release.port';
import type { AdminV2RewardKeyRefusalCode } from '@gogocash/contracts';

const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

function duplicateInTx(
  tx: TransactionToken,
  cause: unknown,
): DuplicateKeyError {
  const direct = pgDirectDuplicateIn(tx, cause);
  return postgresDuplicateIn(tx, cause) ?? direct;
}

/**
 * `RewardKeyReleasePort` on PostgreSQL through direct `pg` (`pg-sql.ts`),
 * backed by `reward_key_refusals` (`0007`), `reward_key_releases` (`0007`),
 * `users` (`0005`), `conversions` (`0006`), `wallet_adjustments` (`0007`),
 * and `scheduled_rewards` (`0007`).
 */
export class PostgresRewardKeyReleaseAdapter extends RewardKeyReleasePort {
  private readonly db: PgQueryExecutor;
  private readonly releasesTable: PgRawSql;
  private readonly refusalsTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;
  private readonly walletAdjustmentsTable: PgRawSql;
  private readonly scheduledRewardsTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.releasesTable = pgTable('reward_key_releases', schema);
    this.refusalsTable = pgTable('reward_key_refusals', schema);
    this.usersTable = pgTable('users', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.walletAdjustmentsTable = pgTable('wallet_adjustments', schema);
    this.scheduledRewardsTable = pgTable('scheduled_rewards', schema);
  }

  async recordRefusal(
    refusal: RewardKeyRefusalRecord,
  ): Promise<'recorded' | 'kept'> {
    const id = randomBytes(12).toString('hex');
    const now = new Date().toISOString();
    const row = await this.db.queryOne<{ id: string }>(
      pgSql`INSERT INTO ${this.refusalsTable} (
              id, idempotency_key, user_id, actor_id, actor_label, code,
              source, created_at
            ) VALUES (
              ${id}, ${refusal.key}, ${refusal.userId.toLowerCase()},
              ${refusal.actorId}, ${refusal.actorLabel}, ${refusal.code},
              ${refusal.source}, ${now}::timestamptz
            )
            ON CONFLICT (idempotency_key) DO NOTHING
            RETURNING id`,
    );
    return row !== null ? 'recorded' : 'kept';
  }

  async isReleased(key: string, session: ClientSession): Promise<boolean> {
    const exec = postgresExecutorOf(session as unknown as TransactionToken);
    const row = await exec.queryOne<{ present: number }>(
      pgSql`SELECT 1 AS present
            FROM ${this.releasesTable}
            WHERE idempotency_key = ${key}
            LIMIT 1`,
    );
    return row !== null;
  }

  async findRefusalHolder(
    key: string,
    session: ClientSession,
  ): Promise<RewardKeyRefusalHolder | null> {
    const exec = postgresExecutorOf(session as unknown as TransactionToken);
    const row = await exec.queryOne<{ id: string; user_id: string }>(
      pgSql`SELECT id, user_id
            FROM ${this.refusalsTable}
            WHERE idempotency_key = ${key}
            LIMIT 1`,
    );
    if (row === null) return null;
    return {
      _id: new Types.ObjectId(row.id),
      user_id: new Types.ObjectId(row.user_id),
    };
  }

  async findRefusal(key: string): Promise<RewardKeyRefusalRow | null> {
    const row = await this.db.queryOne<{
      id: string;
      idempotency_key: string;
      user_id: string;
      actor_id: string;
      actor_label: string;
      code: AdminV2RewardKeyRefusalCode;
      source: string;
      created_at: string;
    }>(
      pgSql`SELECT id, idempotency_key, user_id, actor_id, actor_label, code,
                   source,
                   to_char(created_at AT TIME ZONE 'UTC', ${UTC_FORMAT}) AS created_at
            FROM ${this.refusalsTable}
            WHERE idempotency_key = ${key}
            LIMIT 1`,
    );
    if (row === null) return null;
    return {
      _id: new Types.ObjectId(row.id),
      idempotency_key: row.idempotency_key,
      user_id: new Types.ObjectId(row.user_id),
      actor_id: row.actor_id,
      actor_label: row.actor_label,
      code: row.code,
      source: row.source,
      createdAt: new Date(row.created_at),
    } as RewardKeyRefusalRow;
  }

  async hasCommittedRelease(key: string): Promise<boolean> {
    const row = await this.db.queryOne<{ present: number }>(
      pgSql`SELECT 1 AS present
            FROM ${this.releasesTable}
            WHERE idempotency_key = ${key}
            LIMIT 1`,
    );
    return row !== null;
  }

  async ensureReleaseIndexes(): Promise<void> {
    await this.db.query(pgSql`SELECT 1 FROM ${this.releasesTable} WHERE FALSE`);
    await this.db.query(
      pgSql`SELECT 1 FROM ${this.scheduledRewardsTable} WHERE FALSE`,
    );
  }

  async lockMember(memberId: string, tx: TransactionToken): Promise<void> {
    const exec = postgresExecutorOf(tx);
    const now = new Date().toISOString();
    await exec.execute(
      pgSql`UPDATE ${this.usersTable}
            SET withdraw_lock_seq = COALESCE(withdraw_lock_seq, 0) + 1,
                updated_at = ${now}::timestamptz
            WHERE id = ${memberId.toLowerCase()}`,
    );
  }

  async hasRewardConversion(
    key: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const exec = postgresExecutorOf(tx);
    const row = await exec.queryOne<{ present: number }>(
      pgSql`SELECT 1 AS present
            FROM ${this.conversionsTable}
            WHERE reward_idempotency_key = ${key}
            LIMIT 1`,
    );
    return row !== null;
  }

  async hasRewardRecord(key: string, tx: TransactionToken): Promise<boolean> {
    const exec = postgresExecutorOf(tx);
    const row = await exec.queryOne<{ present: number }>(
      pgSql`SELECT 1 AS present
            FROM ${this.walletAdjustmentsTable}
            WHERE idempotency_key = ${key}
            LIMIT 1`,
    );
    return row !== null;
  }

  async hasScheduledReward(
    key: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const exec = postgresExecutorOf(tx);
    const row = await exec.queryOne<{ present: number }>(
      pgSql`SELECT 1 AS present
            FROM ${this.scheduledRewardsTable}
            WHERE idempotency_key = ${key}
            LIMIT 1`,
    );
    return row !== null;
  }

  async hasReleaseIn(key: string, tx: TransactionToken): Promise<boolean> {
    const exec = postgresExecutorOf(tx);
    const row = await exec.queryOne<{ present: number }>(
      pgSql`SELECT 1 AS present
            FROM ${this.releasesTable}
            WHERE idempotency_key = ${key}
            LIMIT 1`,
    );
    return row !== null;
  }

  async insertRelease(
    release: RewardKeyReleaseRecord,
    tx: TransactionToken,
  ): Promise<void> {
    const exec = postgresExecutorOf(tx);
    const now = new Date().toISOString();
    try {
      await exec.execute(
        pgSql`INSERT INTO ${this.releasesTable} (
                id, idempotency_key, user_id, refusal_code, asked_by_id,
                asked_by, released_by_id, released_by, reason, released_at,
                created_at, updated_at
              ) VALUES (
                ${release.id.toLowerCase()},
                ${release.key},
                ${release.userId.toLowerCase()},
                ${release.refusalCode},
                ${release.askedById},
                ${release.askedBy},
                ${release.releasedById},
                ${release.releasedBy},
                ${release.reason},
                ${release.releasedAt.toISOString()}::timestamptz,
                ${now}::timestamptz,
                ${now}::timestamptz
              )`,
      );
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw duplicateInTx(tx, error);
      }
      throw error;
    }
  }
}
