import { Types } from 'mongoose';

import { isPgUniqueViolation } from 'src/data-access/postgres/pg-sql';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  populateTaskOfferCountries,
  QUEST_SELECT_COLUMNS,
  rowToQuest,
  toObjectIdHex,
  type QuestPgRow,
} from './quest-postgres.mapper';
import type {
  QuestCatalogRow,
  QuestTaskOfferCountries,
} from './quest-task-catalog.port';
import {
  QuestTaskInsightsPort,
  type QuestTaskEventRow,
} from './quest-task-insights.port';

/**
 * Direct-`pg` Postgres implementation of `QuestTaskInsightsPort` backed by
 * `quests`, `offers`, and `quest_task_activities` (`0030`, `0033`, `0043`, `0045`).
 */
export class QuestTaskInsightsPostgresAdapter extends QuestTaskInsightsPort {
  private readonly db: PgQueryExecutor;
  private readonly activities: PgRawSql;
  private readonly quests: PgRawSql;
  private readonly offers: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.activities = pgTable('quest_task_activities', schema);
    this.quests = pgTable('quests', schema);
    this.offers = pgTable('offers', schema);
  }

  async questById(
    id: Types.ObjectId,
    { taskOfferCountries }: QuestTaskOfferCountries,
  ): Promise<QuestCatalogRow | null> {
    const row = await this.db.queryOne<QuestPgRow>(pgSql`
      SELECT ${QUEST_SELECT_COLUMNS}
      FROM ${this.quests}
      WHERE id = ${toObjectIdHex(id)}
      LIMIT 1
    `);
    if (!row) return null;
    const quest = rowToQuest(row);
    return taskOfferCountries
      ? populateTaskOfferCountries(this.db, this.offers, quest)
      : quest;
  }

  async recordEvent(row: QuestTaskEventRow): Promise<'counted' | 'duplicate'> {
    const occurredAtIso = row.occurred_at.toISOString();
    const nowIso = new Date().toISOString();
    try {
      await this.db.execute(pgSql`
        INSERT INTO ${this.activities} (
          id,
          quest_id,
          task_key,
          event_type,
          actor_key,
          actor_kind,
          day_bucket,
          dedupe_key,
          occurrences,
          last_occurred_at,
          task_type,
          occurred_at,
          created_at,
          updated_at
        ) VALUES (
          ${new Types.ObjectId().toHexString()},
          ${toObjectIdHex(row.quest_id)},
          ${row.task_key},
          ${row.event_type},
          ${row.actor_key},
          ${row.actor_kind},
          ${row.day_bucket},
          ${row.dedupe_key},
          1,
          ${occurredAtIso}::timestamptz,
          ${row.task_type ?? null},
          ${occurredAtIso}::timestamptz,
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz
        )
        ON CONFLICT (dedupe_key) DO UPDATE SET
          occurrences = ${this.activities}.occurrences + 1,
          last_occurred_at = GREATEST(${this.activities}.last_occurred_at, EXCLUDED.last_occurred_at),
          updated_at = ${nowIso}::timestamptz
      `);
      return 'counted';
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        return 'duplicate';
      }
      throw error;
    }
  }
}
