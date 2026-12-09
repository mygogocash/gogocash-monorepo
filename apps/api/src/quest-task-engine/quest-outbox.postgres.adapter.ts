import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { pgSql, pgTable, toPgExecutor } from 'src/data-access/postgres/pg-sql';
import { isPostgresUniqueViolation } from 'src/data-access/postgres/transaction.postgres.adapter';

import {
  QuestOutboxPort,
  type QuestOutboxInsertResult,
  type QuestOutboxWrite,
} from './quest-outbox.port';
import {
  newObjectIdHex,
  utcDateBind,
} from './quest-task-engine.postgres.helpers';

/**
 * Direct-`pg` implementation of {@link QuestOutboxPort} backed by `quest_outbox`
 * (`0048_quest_task_engine_tables.sql`).
 */
export class PostgresQuestOutboxAdapter extends QuestOutboxPort {
  private readonly outboxTable;

  constructor(
    private readonly pool: Pool,
    schema?: string,
  ) {
    super();
    this.outboxTable = pgTable('quest_outbox', schema);
  }

  async createIfAbsent(
    row: QuestOutboxWrite,
  ): Promise<QuestOutboxInsertResult> {
    const id = newObjectIdHex();
    const now = new Date();
    const exec = toPgExecutor(this.pool);
    try {
      await exec.execute(pgSql`
        INSERT INTO ${this.outboxTable} (
          id,
          source_type,
          source_event_id,
          aggregate_id,
          event_type,
          transition_version,
          occurred_at,
          payload,
          status,
          attempts,
          available_at,
          created_at,
          updated_at
        ) VALUES (
          ${id},
          ${row.source_type},
          ${row.source_event_id},
          ${row.aggregate_id},
          ${row.event_type},
          ${row.transition_version},
          ${utcDateBind(row.occurred_at)},
          ${JSON.stringify(row.payload)}::jsonb,
          ${row.status},
          ${row.attempts},
          ${utcDateBind(row.available_at)},
          ${utcDateBind(now)},
          ${utcDateBind(now)}
        )
      `);
      return { created: true };
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        return { created: false };
      }
      throw error;
    }
  }

  async upsertIfAbsent(
    row: QuestOutboxWrite,
  ): Promise<QuestOutboxInsertResult> {
    const id = newObjectIdHex();
    const now = new Date();
    const exec = toPgExecutor(this.pool);
    try {
      const inserted = await exec.queryOne<{ id: string }>(pgSql`
        INSERT INTO ${this.outboxTable} (
          id,
          source_type,
          source_event_id,
          aggregate_id,
          event_type,
          transition_version,
          occurred_at,
          payload,
          status,
          attempts,
          available_at,
          created_at,
          updated_at
        ) VALUES (
          ${id},
          ${row.source_type},
          ${row.source_event_id},
          ${row.aggregate_id},
          ${row.event_type},
          ${row.transition_version},
          ${utcDateBind(row.occurred_at)},
          ${JSON.stringify(row.payload)}::jsonb,
          ${row.status},
          ${row.attempts},
          ${utcDateBind(row.available_at)},
          ${utcDateBind(now)},
          ${utcDateBind(now)}
        )
        ON CONFLICT (source_type, source_event_id) DO NOTHING
        RETURNING id
      `);
      return { created: inserted !== null };
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        return { created: false };
      }
      throw error;
    }
  }

  async hasSourceEventOrLegacy(
    sourceType: string,
    sourceEventId: string,
    legacyPattern: string,
  ): Promise<boolean> {
    const exec = toPgExecutor(this.pool);
    const exact = await exec.queryOne<{ present: number }>(pgSql`
      SELECT 1 AS present
      FROM ${this.outboxTable}
      WHERE source_type = ${sourceType}
        AND source_event_id = ${sourceEventId}
      LIMIT 1
    `);
    if (exact !== null) return true;

    const legacy = await exec.queryOne<{ present: number }>(pgSql`
      SELECT 1 AS present
      FROM ${this.outboxTable}
      WHERE source_type = ${sourceType}
        AND source_event_id ~ ${legacyPattern}
      LIMIT 1
    `);
    return legacy !== null;
  }

  async findExistingSourceEventIds(
    sourceType: string,
    sourceEventIds: readonly string[],
  ): Promise<string[]> {
    if (sourceEventIds.length === 0) return [];
    const exec = toPgExecutor(this.pool);
    const rows = await exec.query<{ source_event_id: string }>(pgSql`
      SELECT source_event_id
      FROM ${this.outboxTable}
      WHERE source_type = ${sourceType}
        AND source_event_id = ANY(${[...sourceEventIds]}::text[])
    `);
    return rows.map((row) => row.source_event_id);
  }

  async findRetryableIds(limit: number): Promise<Types.ObjectId[]> {
    const exec = toPgExecutor(this.pool);
    const rows = await exec.query<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.outboxTable}
      WHERE status = 'retryable'
      ORDER BY available_at ASC NULLS FIRST, created_at ASC NULLS FIRST
      LIMIT ${limit}
    `);
    return rows.map((row) => new Types.ObjectId(row.id));
  }

  async requeueRetryable(ids: readonly Types.ObjectId[]): Promise<number> {
    if (ids.length === 0) return 0;
    const hexIds = ids.map((id) => id.toHexString().toLowerCase());
    const now = new Date();
    const exec = toPgExecutor(this.pool);
    return exec.execute(pgSql`
      UPDATE ${this.outboxTable}
      SET available_at = ${utcDateBind(now)},
          updated_at = ${utcDateBind(now)}
      WHERE id = ANY(${hexIds}::text[])
        AND status = 'retryable'
    `);
  }
}
