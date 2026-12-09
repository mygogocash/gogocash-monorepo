import type { Pool } from 'pg';

import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
} from 'src/data-access/postgres/pg-sql';

import { SharePort, type ShareQuestRow } from './share.port';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

type ShareQuestSqlRow = {
  id: string;
  quest_type: string | null;
  description_en: string | null;
  description_th: string | null;
  end_date: string | null;
  rewards: unknown;
};

/**
 * `SharePort` on PostgreSQL (`0030_quests.sql`).
 *
 * Reads a published quest (where `publication_status IS DISTINCT FROM 'draft'`)
 * with the named card projection only, parsing `end_date` in UTC so server
 * timezone settings never shift instants.
 */
export class PostgresShareAdapter extends SharePort {
  private readonly db: ReturnType<typeof toPgPoolExecutor>;
  private readonly questsTable: ReturnType<typeof pgTable>;

  constructor(pool: Pool, schema?: string) {
    super();
    this.db = toPgPoolExecutor(pool);
    this.questsTable = pgTable('quests', schema);
  }

  async findPublishedQuest(questId: string): Promise<ShareQuestRow | null> {
    if (!OBJECT_ID_HEX.test(questId)) {
      throw new Error(`Invalid quest id: ${questId}`);
    }
    const normalizedId = questId.toLowerCase();
    const rows = await this.db.query<ShareQuestSqlRow>(pgSql`
      SELECT id,
             quest_type,
             description_en,
             description_th,
             to_char(end_date AT TIME ZONE 'UTC', ${UTC_FORMAT}) AS end_date,
             rewards
        FROM ${this.questsTable}
       WHERE id = ${normalizedId}
         AND publication_status IS DISTINCT FROM 'draft'
       LIMIT 1
    `);
    const row = rows[0];
    if (!row) return null;

    const out: ShareQuestRow = { _id: row.id };
    if (row.quest_type !== null) out.quest_type = row.quest_type;
    if (row.description_en !== null) out.description_en = row.description_en;
    if (row.description_th !== null) out.description_th = row.description_th;
    if (row.end_date !== null) out.end_date = new Date(row.end_date);
    if (row.rewards !== null) out.rewards = row.rewards;
    return out;
  }
}
