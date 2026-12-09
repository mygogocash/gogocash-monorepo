import type { Types } from 'mongoose';
import type { Pool } from 'pg';

import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  QuestConfigFencePort,
  type QuestConfigWindow,
  type QuestFreezeCandidate,
  type SourceConfigFenceRecord,
} from './quest-config-fence.port';
import { QUEST_TASK_V2_CANONICAL_FENCE_ID } from './quest-task-index.contract';
import {
  parseUtcDate,
  toObjectId,
  toObjectIdHex,
  utcDateBind,
  utcIsoSelect,
} from './quest-task-engine.postgres.helpers';

/**
 * Direct-`pg` implementation of {@link QuestConfigFencePort} backed by
 * `quest_source_config_fence`, `quests`, `quest_task_progress`, `points`,
 * `quest_account_transitions`, and `quest_conversion_transitions`
 * (`0003`, `0030`, `0048`).
 */
export class PostgresQuestConfigFenceAdapter extends QuestConfigFencePort {
  private readonly fencesTable;
  private readonly questsTable;
  private readonly progressTable;
  private readonly pointsTable;
  private readonly accountTransitionsTable;
  private readonly conversionTransitionsTable;

  constructor(_pool: Pool, schema?: string) {
    super();
    this.fencesTable = pgTable('quest_source_config_fence', schema);
    this.questsTable = pgTable('quests', schema);
    this.progressTable = pgTable('quest_task_progress', schema);
    this.pointsTable = pgTable('points', schema);
    this.accountTransitionsTable = pgTable('quest_account_transitions', schema);
    this.conversionTransitionsTable = pgTable(
      'quest_conversion_transitions',
      schema,
    );
  }

  async readSourceFence(
    tx: TransactionToken,
  ): Promise<SourceConfigFenceRecord | null> {
    const exec = postgresExecutorOf(tx);
    const row = await exec.queryOne<{
      id: string;
      fence_key: string;
      revision: number;
    }>(pgSql`
      SELECT id, fence_key, revision
      FROM ${this.fencesTable}
      WHERE id = ${QUEST_TASK_V2_CANONICAL_FENCE_ID}
        AND fence_key = ${QUEST_TASK_V2_CANONICAL_FENCE_ID}
      LIMIT 1
    `);
    if (!row) return null;
    return {
      _id: row.id,
      fence_key: row.fence_key,
      revision: row.revision,
    };
  }

  async advanceSourceFence(
    revision: number,
    tx: TransactionToken,
  ): Promise<boolean> {
    const exec = postgresExecutorOf(tx);
    const now = new Date();
    const count = await exec.execute(pgSql`
      UPDATE ${this.fencesTable}
      SET revision = revision + 1,
          updated_at = ${utcDateBind(now)}
      WHERE id = ${QUEST_TASK_V2_CANONICAL_FENCE_ID}
        AND fence_key = ${QUEST_TASK_V2_CANONICAL_FENCE_ID}
        AND revision = ${revision}
    `);
    return count === 1;
  }

  async findFreezeCandidates(
    qualifyingAt: Date,
    tx: TransactionToken,
  ): Promise<QuestFreezeCandidate[]> {
    const exec = postgresExecutorOf(tx);
    const boundAt = utcDateBind(qualifyingAt);
    const rows = await exec.query<{
      id: string;
      config_revision: number | null;
      task_v2_state_frozen_at_iso: string | null;
    }>(pgSql`
      SELECT
        id,
        config_revision,
        ${utcIsoSelect('task_v2_state_frozen_at', 'task_v2_state_frozen_at_iso')}
      FROM ${this.questsTable}
      WHERE reward_model = 'task_v2'
        AND publication_status IS DISTINCT FROM 'draft'
        AND start_date <= ${boundAt}
        AND end_date >= ${boundAt}
    `);
    return rows.map((row) => ({
      _id: toObjectId(row.id),
      config_revision: row.config_revision ?? 0,
      task_v2_state_frozen_at: parseUtcDate(row.task_v2_state_frozen_at_iso),
    }));
  }

  async freezeQuest(
    questId: Types.ObjectId,
    revision: number,
    qualifyingAt: Date,
    frozenAt: Date,
    tx: TransactionToken,
  ): Promise<boolean> {
    const exec = postgresExecutorOf(tx);
    const boundAt = utcDateBind(qualifyingAt);
    const now = new Date();
    const count = await exec.execute(pgSql`
      UPDATE ${this.questsTable}
      SET task_v2_state_frozen_at = ${utcDateBind(frozenAt)},
          task_v2_state_frozen_revision = ${revision},
          task_v2_state_frozen_reason = 'outbox',
          updated_at = ${utcDateBind(now)}
      WHERE id = ${toObjectIdHex(questId)}
        AND reward_model = 'task_v2'
        AND publication_status IS DISTINCT FROM 'draft'
        AND COALESCE(config_revision, 0) = ${revision}
        AND start_date <= ${boundAt}
        AND end_date >= ${boundAt}
        AND task_v2_state_frozen_at IS NULL
    `);
    return count === 1;
  }

  async readConfigWindow(
    questId: Types.ObjectId,
    tx: TransactionToken,
  ): Promise<QuestConfigWindow | null> {
    const exec = postgresExecutorOf(tx);
    const row = await exec.queryOne<{
      start_date_iso: string | null;
      end_date_iso: string | null;
      task_v2_state_frozen_at_iso: string | null;
      task_v2_state_frozen_reason: string | null;
    }>(pgSql`
      SELECT
        ${utcIsoSelect('start_date', 'start_date_iso')},
        ${utcIsoSelect('end_date', 'end_date_iso')},
        ${utcIsoSelect('task_v2_state_frozen_at', 'task_v2_state_frozen_at_iso')},
        task_v2_state_frozen_reason
      FROM ${this.questsTable}
      WHERE id = ${toObjectIdHex(questId)}
      LIMIT 1
    `);
    if (!row) return null;
    return {
      start_date: parseUtcDate(row.start_date_iso)!,
      end_date: parseUtcDate(row.end_date_iso)!,
      task_v2_state_frozen_at: parseUtcDate(row.task_v2_state_frozen_at_iso),
      task_v2_state_frozen_reason: row.task_v2_state_frozen_reason ?? undefined,
    };
  }

  async hasProgress(
    questId: Types.ObjectId,
    tx: TransactionToken,
  ): Promise<boolean> {
    const exec = postgresExecutorOf(tx);
    const row = await exec.queryOne<{ present: number }>(pgSql`
      SELECT 1 AS present
      FROM ${this.progressTable}
      WHERE quest_id = ${toObjectIdHex(questId)}
      LIMIT 1
    `);
    return row !== null;
  }

  async hasAward(questId: string, tx: TransactionToken): Promise<boolean> {
    const exec = postgresExecutorOf(tx);
    const prefix = `quest:${questId}:task:`;
    const row = await exec.queryOne<{ present: number }>(pgSql`
      SELECT 1 AS present
      FROM ${this.pointsTable}
      WHERE starts_with(idempotency_key, ${prefix})
      LIMIT 1
    `);
    return row !== null;
  }

  async hasAccountSource(
    start: Date,
    end: Date,
    tx: TransactionToken,
  ): Promise<boolean> {
    const exec = postgresExecutorOf(tx);
    const row = await exec.queryOne<{ present: number }>(pgSql`
      SELECT 1 AS present
      FROM ${this.accountTransitionsTable}
      WHERE occurred_at >= ${utcDateBind(start)}
        AND occurred_at <= ${utcDateBind(end)}
      LIMIT 1
    `);
    return row !== null;
  }

  async hasConversionSource(
    start: Date,
    end: Date,
    tx: TransactionToken,
  ): Promise<boolean> {
    const exec = postgresExecutorOf(tx);
    const row = await exec.queryOne<{ present: number }>(pgSql`
      SELECT 1 AS present
      FROM ${this.conversionTransitionsTable}
      WHERE quarantined IS DISTINCT FROM true
        AND ("current" ->> 'datetime_conversion') IS NOT NULL
        AND ("current" ->> 'datetime_conversion')::timestamptz >= ${utcDateBind(start)}
        AND ("current" ->> 'datetime_conversion')::timestamptz <= ${utcDateBind(end)}
      LIMIT 1
    `);
    return row !== null;
  }
}
