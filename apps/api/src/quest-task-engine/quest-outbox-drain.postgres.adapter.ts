import { Types } from 'mongoose';
import type { Pool } from 'pg';

import type {
  AdDoubleLedgerPort,
  AdDoubleReversalRow,
  AdLedgerRow,
} from 'src/ads/ad-double-ledger.port';
import { reverseQuestTaskAdDoubleIfAwardReversed } from 'src/ads/ad-double-reversal';
import { pgSql, pgTable, toPgExecutor } from 'src/data-access/postgres/pg-sql';
import {
  isPostgresUniqueViolation,
  postgresDuplicateIn,
  postgresExecutorOf,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  QuestOutboxDrainPort,
  type AdDoubleReversal,
  type IngestionRetryableInsert,
  type QuestEventIngestionState,
  type QuestOutboxDrainRow,
} from './quest-outbox-drain.port';
import {
  execFor,
  newObjectIdHex,
  parseUtcDate,
  toObjectId,
  toObjectIdHex,
  utcDateBind,
  utcIsoSelect,
} from './quest-task-engine.postgres.helpers';

interface RawOutboxRow extends Record<string, unknown> {
  id: string;
  source_type: string;
  source_event_id: string;
  aggregate_id: string;
  event_type: string;
  transition_version: number;
  occurred_at_iso: string;
  payload: Record<string, unknown>;
  status: string;
  attempts: number;
  lease_token: string | null;
  lease_expires_at_iso: string | null;
  available_at_iso: string | null;
  completed_at_iso: string | null;
  last_error: string | null;
  created_at_iso: string | null;
  updated_at_iso: string | null;
}

interface RawPointRow extends Record<string, unknown> {
  id: string;
  user_id: string;
  user_id_kind: string;
  conversion_id: number | null;
  point: number;
  type: string;
  action: string;
  idempotency_key: string | null;
}

function mapOutboxRow(row: RawOutboxRow): QuestOutboxDrainRow {
  const out: QuestOutboxDrainRow = {
    _id: toObjectId(row.id),
    source_type: row.source_type,
    source_event_id: row.source_event_id,
    aggregate_id: row.aggregate_id,
    event_type: row.event_type,
    transition_version: row.transition_version,
    occurred_at: parseUtcDate(row.occurred_at_iso)!,
    payload: row.payload,
    status: row.status,
    attempts: row.attempts,
  };
  if (row.lease_token !== null) out.lease_token = row.lease_token;
  const leaseExpiresAt = parseUtcDate(row.lease_expires_at_iso);
  if (leaseExpiresAt) out.lease_expires_at = leaseExpiresAt;
  const availableAt = parseUtcDate(row.available_at_iso);
  if (availableAt) out.available_at = availableAt;
  const completedAt = parseUtcDate(row.completed_at_iso);
  if (completedAt) out.completed_at = completedAt;
  if (row.last_error !== null) out.last_error = row.last_error;
  const createdAt = parseUtcDate(row.created_at_iso);
  if (createdAt) out.createdAt = createdAt;
  const updatedAt = parseUtcDate(row.updated_at_iso);
  if (updatedAt) out.updatedAt = updatedAt;
  return out;
}

function mapPointRow(row: RawPointRow): AdLedgerRow {
  return {
    _id: toObjectId(row.id),
    user_id:
      row.user_id_kind === 'objectid' ? toObjectId(row.user_id) : row.user_id,
    ...(row.conversion_id === null
      ? {}
      : { conversion_id: Number(row.conversion_id) }),
    point: Number(row.point),
    type: row.type,
    action: row.action,
    ...(row.idempotency_key === null
      ? {}
      : { idempotency_key: row.idempotency_key }),
  };
}

function splitMemberId(value: unknown): {
  id: string;
  kind: 'objectid' | 'string';
} {
  if (value instanceof Types.ObjectId) {
    return { id: value.toHexString().toLowerCase(), kind: 'objectid' };
  }
  return { id: String(value), kind: 'string' };
}

/**
 * Direct-`pg` implementation of {@link QuestOutboxDrainPort} backed by
 * `quest_outbox`, `quest_event_ingestions`, and `points` (`0003`, `0048`).
 */
export class PostgresQuestOutboxDrainAdapter extends QuestOutboxDrainPort {
  private readonly outboxTable;
  private readonly ingestionsTable;
  private readonly pointsTable;

  constructor(
    private readonly pool: Pool,
    schema?: string,
  ) {
    super();
    this.outboxTable = pgTable('quest_outbox', schema);
    this.ingestionsTable = pgTable('quest_event_ingestions', schema);
    this.pointsTable = pgTable('points', schema);
  }

  async claimNext(
    leaseToken: string,
    now: Date,
    leaseExpiresAt: Date,
  ): Promise<QuestOutboxDrainRow | null> {
    const exec = toPgExecutor(this.pool);
    const boundNow = utcDateBind(now);
    const boundStamp = utcDateBind(new Date());
    const row = await exec.queryOne<RawOutboxRow>(pgSql`
      WITH candidate AS (
        SELECT id
        FROM ${this.outboxTable}
        WHERE (
          (
            status IN ('pending', 'retryable')
            AND (available_at IS NULL OR available_at <= ${boundNow})
          )
          OR (
            status = 'leased'
            AND lease_expires_at <= ${boundNow}
          )
        )
        ORDER BY created_at ASC NULLS FIRST, id ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      UPDATE ${this.outboxTable} AS q
      SET status = 'leased',
          lease_token = ${leaseToken},
          lease_expires_at = ${utcDateBind(leaseExpiresAt)},
          attempts = q.attempts + 1,
          last_error = NULL,
          updated_at = ${boundStamp}
      FROM candidate
      WHERE q.id = candidate.id
      RETURNING
        q.id,
        q.source_type,
        q.source_event_id,
        q.aggregate_id,
        q.event_type,
        q.transition_version,
        ${utcIsoSelect('q.occurred_at', 'occurred_at_iso')},
        q.payload,
        q.status,
        q.attempts,
        q.lease_token,
        ${utcIsoSelect('q.lease_expires_at', 'lease_expires_at_iso')},
        ${utcIsoSelect('q.available_at', 'available_at_iso')},
        ${utcIsoSelect('q.completed_at', 'completed_at_iso')},
        q.last_error,
        ${utcIsoSelect('q.created_at', 'created_at_iso')},
        ${utcIsoSelect('q.updated_at', 'updated_at_iso')}
    `);
    return row ? mapOutboxRow(row) : null;
  }

  async findOwned(
    id: Types.ObjectId,
    leaseToken: string,
    tx: TransactionToken,
  ): Promise<QuestOutboxDrainRow | null> {
    const exec = postgresExecutorOf(tx);
    const row = await exec.queryOne<RawOutboxRow>(pgSql`
      SELECT
        id,
        source_type,
        source_event_id,
        aggregate_id,
        event_type,
        transition_version,
        ${utcIsoSelect('occurred_at', 'occurred_at_iso')},
        payload,
        status,
        attempts,
        lease_token,
        ${utcIsoSelect('lease_expires_at', 'lease_expires_at_iso')},
        ${utcIsoSelect('available_at', 'available_at_iso')},
        ${utcIsoSelect('completed_at', 'completed_at_iso')},
        last_error,
        ${utcIsoSelect('created_at', 'created_at_iso')},
        ${utcIsoSelect('updated_at', 'updated_at_iso')}
      FROM ${this.outboxTable}
      WHERE id = ${toObjectIdHex(id)}
        AND status = 'leased'
        AND lease_token = ${leaseToken}
      LIMIT 1
    `);
    return row ? mapOutboxRow(row) : null;
  }

  async complete(
    id: Types.ObjectId,
    leaseToken: string,
    completedAt: Date,
    tx: TransactionToken,
  ): Promise<boolean> {
    const exec = postgresExecutorOf(tx);
    const now = new Date();
    try {
      const count = await exec.execute(pgSql`
        UPDATE ${this.outboxTable}
        SET status = 'completed',
            completed_at = ${utcDateBind(completedAt)},
            lease_token = NULL,
            lease_expires_at = NULL,
            last_error = NULL,
            updated_at = ${utcDateBind(now)}
        WHERE id = ${toObjectIdHex(id)}
          AND status = 'leased'
          AND lease_token = ${leaseToken}
      `);
      return count === 1;
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        throw postgresDuplicateIn(tx, error);
      }
      throw error;
    }
  }

  async release(
    id: Types.ObjectId,
    leaseToken: string,
    retryAt: Date,
    lastError: string,
  ): Promise<void> {
    const exec = toPgExecutor(this.pool);
    const now = new Date();
    await exec.execute(pgSql`
      UPDATE ${this.outboxTable}
      SET status = 'retryable',
          available_at = ${utcDateBind(retryAt)},
          last_error = ${lastError},
          lease_token = NULL,
          lease_expires_at = NULL,
          updated_at = ${utcDateBind(now)}
      WHERE id = ${toObjectIdHex(id)}
        AND status = 'leased'
        AND lease_token = ${leaseToken}
    `);
  }

  async findIngestion(
    sourceType: string,
    sourceEventId: string,
  ): Promise<QuestEventIngestionState | null> {
    const exec = toPgExecutor(this.pool);
    const row = await exec.queryOne<{ id: string; status: string }>(pgSql`
      SELECT id, status
      FROM ${this.ingestionsTable}
      WHERE source_type = ${sourceType}
        AND source_event_id = ${sourceEventId}
      LIMIT 1
    `);
    return row ? { _id: toObjectId(row.id), status: row.status } : null;
  }

  async markIngestionRetryableById(
    id: Types.ObjectId,
    errorCode: string,
  ): Promise<void> {
    const exec = toPgExecutor(this.pool);
    const now = new Date();
    await exec.execute(pgSql`
      UPDATE ${this.ingestionsTable}
      SET status = 'retryable',
          error_code = ${errorCode},
          updated_at = ${utcDateBind(now)}
      WHERE id = ${toObjectIdHex(id)}
        AND status NOT IN ('completed', 'ignored', 'quarantined')
    `);
  }

  async insertIngestionRetryableIfAbsent(
    sourceType: string,
    sourceEventId: string,
    errorCode: string,
  ): Promise<IngestionRetryableInsert> {
    const exec = toPgExecutor(this.pool);
    const id = newObjectIdHex();
    const now = new Date();
    const boundNow = utcDateBind(now);
    try {
      await exec.execute(pgSql`
        INSERT INTO ${this.ingestionsTable} (
          id,
          source_type,
          source_event_id,
          status,
          error_code,
          created_at,
          updated_at
        ) VALUES (
          ${id},
          ${sourceType},
          ${sourceEventId},
          'retryable',
          ${errorCode},
          ${boundNow},
          ${boundNow}
        )
        ON CONFLICT (source_type, source_event_id) DO UPDATE
        SET updated_at = EXCLUDED.updated_at
      `);
      return 'applied';
    } catch (error) {
      if (isPostgresUniqueViolation(error)) return 'duplicate';
      throw error;
    }
  }

  async markIngestionRetryableByKey(
    sourceType: string,
    sourceEventId: string,
    errorCode: string,
  ): Promise<void> {
    const exec = toPgExecutor(this.pool);
    const now = new Date();
    await exec.execute(pgSql`
      UPDATE ${this.ingestionsTable}
      SET status = 'retryable',
          error_code = ${errorCode},
          updated_at = ${utcDateBind(now)}
      WHERE source_type = ${sourceType}
        AND source_event_id = ${sourceEventId}
        AND status NOT IN ('completed', 'ignored', 'quarantined')
    `);
  }

  reverseAdDoubleIfAwardReversed(
    member: Types.ObjectId,
    identity: string,
  ): Promise<AdDoubleReversal> {
    const ledger = this.adDoubleLedger();
    return reverseQuestTaskAdDoubleIfAwardReversed({
      ledger,
      member,
      identity,
    });
  }

  private adDoubleLedger(): Pick<
    AdDoubleLedgerPort,
    'awardRows' | 'entryByKey' | 'insertReversal'
  > {
    return {
      awardRows: async (
        member: Types.ObjectId,
        keyPrefix: string,
      ): Promise<AdLedgerRow[]> => {
        const exec = toPgExecutor(this.pool);
        const memberHex = member.toHexString().toLowerCase();
        const rows = await exec.query<RawPointRow>(pgSql`
          SELECT
            id,
            user_id,
            user_id_kind,
            conversion_id,
            point,
            type,
            action,
            idempotency_key
          FROM ${this.pointsTable}
          WHERE user_id = ${memberHex}
            AND user_id_kind = 'objectid'
            AND starts_with(idempotency_key, ${keyPrefix})
        `);
        return rows.map(mapPointRow);
      },
      entryByKey: async (
        key: string,
        tx: TransactionToken | null,
      ): Promise<AdLedgerRow | null> => {
        if (!key) return null;
        const exec = execFor(this.pool, tx);
        const row = await exec.queryOne<RawPointRow>(pgSql`
          SELECT
            id,
            user_id,
            user_id_kind,
            conversion_id,
            point,
            type,
            action,
            idempotency_key
          FROM ${this.pointsTable}
          WHERE idempotency_key = ${key}
            AND idempotency_key > ''
          LIMIT 1
        `);
        return row ? mapPointRow(row) : null;
      },
      insertReversal: async (
        row: AdDoubleReversalRow,
        tx: TransactionToken | null,
      ): Promise<'created' | 'exists'> => {
        const exec = execFor(this.pool, tx);
        const id = newObjectIdHex();
        const now = new Date();
        const { id: userId, kind: userIdKind } = splitMemberId(row.user_id);
        try {
          const inserted = await exec.queryOne<{ id: string }>(pgSql`
            INSERT INTO ${this.pointsTable} (
              id,
              user_id,
              user_id_kind,
              conversion_id,
              point,
              type,
              action,
              idempotency_key,
              created_at,
              updated_at
            ) VALUES (
              ${id},
              ${userId},
              ${userIdKind},
              ${row.conversion_id},
              ${row.point},
              ${row.type},
              ${row.action},
              ${row.idempotency_key},
              ${utcDateBind(now)},
              ${utcDateBind(now)}
            )
            ON CONFLICT (idempotency_key) WHERE idempotency_key > '' DO NOTHING
            RETURNING id
          `);
          return inserted !== null ? 'created' : 'exists';
        } catch (error) {
          if (tx || !isPostgresUniqueViolation(error)) throw error;
          return 'exists';
        }
      },
    };
  }
}
