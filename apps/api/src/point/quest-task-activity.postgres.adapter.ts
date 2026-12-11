import { Types } from 'mongoose';

import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  QuestTaskActivityPort,
  type QuestTaskEngagementRange,
  type QuestTaskEngagementRow,
} from './quest-task-activity.port';

interface EngagementRow extends Record<string, unknown> {
  task_key: string;
  event_type: 'view' | 'click';
  task_type: string | null;
  total_occurrences: string | number;
  people: string | number;
  people_authed: string | number;
}

/**
 * Direct-`pg` Postgres implementation of `QuestTaskActivityPort` backed by
 * `quest_task_activities` (`0045_user_identity_and_erasure_tables.sql`).
 */
export class QuestTaskActivityPostgresAdapter extends QuestTaskActivityPort {
  private readonly db: PgQueryExecutor;
  private readonly activities: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.activities = pgTable('quest_task_activities', schema);
  }

  async engagementByTask(
    questId: string,
    range: QuestTaskEngagementRange,
  ): Promise<QuestTaskEngagementRow[]> {
    const fromClause = range.from
      ? pgSql`AND occurred_at >= ${range.from.toISOString()}::timestamptz`
      : pgRaw('');
    const toClause = range.to
      ? pgSql`AND occurred_at <= ${range.to.toISOString()}::timestamptz`
      : pgRaw('');

    const rows = await this.db.query<EngagementRow>(pgSql`
      WITH per_actor AS (
        SELECT
          task_key,
          event_type,
          actor_key,
          actor_kind,
          SUM(occurrences)::bigint AS occurrences,
          MAX(task_type) FILTER (WHERE task_type IS NOT NULL) AS task_type
        FROM ${this.activities}
        WHERE quest_id = ${new Types.ObjectId(questId).toHexString()}
          ${fromClause}
          ${toClause}
        GROUP BY task_key, event_type, actor_key, actor_kind
      )
      SELECT
        task_key,
        event_type,
        MAX(task_type) FILTER (WHERE task_type IS NOT NULL) AS task_type,
        SUM(occurrences)::float8 AS total_occurrences,
        COUNT(*)::int AS people,
        COUNT(*) FILTER (WHERE actor_kind = 'user')::int AS people_authed
      FROM per_actor
      GROUP BY task_key, event_type
    `);

    return rows.map((row) => ({
      _id: {
        task_key: row.task_key,
        event_type: row.event_type,
      },
      task_type: row.task_type ?? undefined,
      totalOccurrences: Number(row.total_occurrences),
      people: Number(row.people),
      peopleAuthed: Number(row.people_authed),
    }));
  }
}
