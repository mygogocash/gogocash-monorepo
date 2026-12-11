import { Types } from 'mongoose';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  QuestAutoClosePort,
  type QuestAutoCloseCandidateRow,
} from './quest-auto-close.port';

interface AutoClosePgRow extends Record<string, unknown> {
  id: string;
  status: string | null;
  start_date: Date | null;
  end_date: Date | null;
  campaign_revision: number | null;
}

/**
 * Direct-`pg` Postgres implementation of `QuestAutoClosePort` backed by
 * `quests` (`0030_quests.sql`).
 */
export class QuestAutoClosePostgresAdapter extends QuestAutoClosePort {
  private readonly db: PgQueryExecutor;
  private readonly quests: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.quests = pgTable('quests', schema);
  }

  async questsNotClosed(): Promise<QuestAutoCloseCandidateRow[]> {
    const rows = await this.db.query<AutoClosePgRow>(pgSql`
      SELECT id, status, start_date, end_date, campaign_revision
      FROM ${this.quests}
      WHERE status IS DISTINCT FROM 'close'
    `);

    return rows.map((row) => {
      const candidate: QuestAutoCloseCandidateRow = {
        _id: new Types.ObjectId(row.id),
      };
      if (row.status !== null) candidate.status = row.status;
      if (row.start_date !== null) candidate.start_date = row.start_date;
      if (row.end_date !== null) candidate.end_date = row.end_date;
      if (row.campaign_revision !== null) {
        candidate.campaign_revision = row.campaign_revision;
      }
      return candidate;
    });
  }
}
