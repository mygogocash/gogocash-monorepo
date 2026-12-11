import { randomBytes } from 'node:crypto';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import { MediaPort, type MediaOriginalRecord } from './media.port';

/**
 * `MediaPort` on PostgreSQL through direct `pg` (`pg-sql.ts`), backed by
 * `media_original_archive` (`0051_platform_ops_and_misc_tables.sql`).
 */
export class PostgresMediaAdapter extends MediaPort {
  private readonly db: PgQueryExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.table = pgTable('media_original_archive', schema);
  }

  async upsertOriginal(record: MediaOriginalRecord): Promise<void> {
    const id = randomBytes(12).toString('hex');
    const now = new Date().toISOString();
    await this.db.execute(pgSql`
      INSERT INTO ${this.table} (
        id, object_key, served_url, folder, drive_file_id, drive_url,
        content_type, sha256, created_at, updated_at
      ) VALUES (
        ${id},
        ${record.object_key},
        ${record.served_url},
        ${record.folder},
        ${record.drive_file_id},
        ${record.drive_url},
        ${record.content_type ?? null},
        ${record.sha256 ?? null},
        ${now}::timestamptz,
        ${now}::timestamptz
      )
      ON CONFLICT (object_key) DO UPDATE SET
        served_url = EXCLUDED.served_url,
        folder = EXCLUDED.folder,
        drive_file_id = EXCLUDED.drive_file_id,
        drive_url = EXCLUDED.drive_url,
        content_type = EXCLUDED.content_type,
        sha256 = EXCLUDED.sha256,
        updated_at = EXCLUDED.updated_at
    `);
  }
}
