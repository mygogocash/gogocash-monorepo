import { ServiceUnavailableException } from '@nestjs/common';
import type { Pool } from 'pg';

import {
  type PgQueryExecutor,
  pgSql,
  pgTable,
  toPgExecutor,
} from 'src/data-access/postgres/pg-sql';

import { QUEST_TASK_V2_CANONICAL_FENCE_ID } from './quest-task-index.contract';
import {
  type IdentityIndexInspection,
  type QuestTaskTransactionCapability,
  QuestTaskTransactionPort,
  type SourceConfigFenceRecord,
} from './quest-task-transaction.port';

/**
 * PostgreSQL adapter for `QuestTaskTransactionPort`: verifies pool
 * connectivity and reads `quest_source_config_fence` via `pg-sql`.
 */
export class PostgresQuestTaskTransactionAdapter extends QuestTaskTransactionPort {
  private readonly fencesTable;
  private readonly exec: PgQueryExecutor;
  private readonly schema: string;

  constructor(pool: Pool, schema = 'public') {
    super();
    this.schema = schema;
    this.exec = toPgExecutor(pool);
    this.fencesTable = pgTable('quest_source_config_fence', schema);
  }

  async capability(): Promise<QuestTaskTransactionCapability> {
    try {
      await this.exec.queryOne<{ ok: number }>(pgSql`SELECT 1 AS ok`);
      return {
        supported: true,
        topology: 'postgres',
        logical_sessions: true,
      };
    } catch {
      return {
        supported: false,
        topology: 'unavailable',
        logical_sessions: false,
      };
    }
  }

  async inspectIdentityIndexes(): Promise<IdentityIndexInspection> {
    // PostgreSQL migrations enforce unique constraints and indexes on the
    // task-v2 tables at schema creation time; report whether the canonical
    // fence table exists in the configured schema.
    try {
      const row = await this.exec.queryOne<{ present: boolean }>(pgSql`
        SELECT EXISTS (
          SELECT 1
          FROM information_schema.tables
          WHERE table_schema = ${this.schema}
            AND table_name = 'quest_source_config_fence'
        ) AS present
      `);
      const present = Boolean(row?.present);
      return {
        missing: present ? [] : ['quest_source_config_fence'],
        taskV2ArtifactsDetected: present,
      };
    } catch {
      throw new ServiceUnavailableException(
        'Quest task-v2 identity index readiness could not be verified; source mutations are blocked.',
      );
    }
  }

  async readCanonicalSourceConfigFence(): Promise<SourceConfigFenceRecord | null> {
    try {
      const row = await this.exec.queryOne<{
        id: string;
        fence_key: string;
        revision: number | string;
      }>(pgSql`
        SELECT id, fence_key, revision
        FROM ${this.fencesTable}
        WHERE id = ${QUEST_TASK_V2_CANONICAL_FENCE_ID}
           OR fence_key = ${QUEST_TASK_V2_CANONICAL_FENCE_ID}
        LIMIT 1
      `);
      if (!row) return null;
      return {
        _id: row.id,
        fence_key: row.fence_key,
        revision:
          typeof row.revision === 'string'
            ? Number(row.revision)
            : row.revision,
      };
    } catch {
      throw new ServiceUnavailableException(
        'Quest task-v2 durable journal readiness could not be verified; source mutations are blocked.',
      );
    }
  }
}
