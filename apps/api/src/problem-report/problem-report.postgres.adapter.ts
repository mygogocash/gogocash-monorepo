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
  ProblemReportPort,
  type NewProblemReportRecord,
  type StoredProblemReportSettings,
} from './problem-report.port';
import { PROBLEM_REPORT_SETTINGS_ID } from './schemas/problem-report-settings.schema';

const SETTINGS_SELECT = pgRaw(
  `id, email, updated_by,
   to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
   to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc`,
);

type SettingsSqlRow = {
  id: string;
  email: string | null;
  updated_by: string | null;
  created_at_utc: string | null;
  updated_at_utc: string | null;
};

/**
 * `ProblemReportPort` on PostgreSQL through direct `pg` (`pg-sql.ts`), backed
 * by `problem_report_settings` and `problem_report_records`
 * (`0051_platform_ops_and_misc_tables.sql`).
 */
export class PostgresProblemReportAdapter extends ProblemReportPort {
  private readonly db: PgQueryExecutor;
  private readonly settings: PgRawSql;
  private readonly records: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.settings = pgTable('problem_report_settings', schema);
    this.records = pgTable('problem_report_records', schema);
  }

  async findSettings(): Promise<StoredProblemReportSettings | null> {
    const row = await this.db.queryOne<SettingsSqlRow>(pgSql`
      SELECT ${SETTINGS_SELECT}
      FROM ${this.settings}
      WHERE id = ${PROBLEM_REPORT_SETTINGS_ID}
    `);
    return row ? mapSettingsRow(row, false) : null;
  }

  async setAddress(
    email: string | null,
    updatedBy: string,
  ): Promise<StoredProblemReportSettings | null> {
    const now = new Date().toISOString();
    const row = await this.db.queryOne<SettingsSqlRow>(pgSql`
      INSERT INTO ${this.settings} (
        id, email, updated_by, created_at, updated_at
      ) VALUES (
        ${PROBLEM_REPORT_SETTINGS_ID},
        ${email},
        ${updatedBy},
        ${now}::timestamptz,
        ${now}::timestamptz
      )
      ON CONFLICT (id) DO UPDATE SET
        email = EXCLUDED.email,
        updated_by = EXCLUDED.updated_by,
        updated_at = EXCLUDED.updated_at
      RETURNING ${SETTINGS_SELECT}
    `);
    return row ? mapSettingsRow(row, true) : null;
  }

  async countRecordsSince(since: Date): Promise<number> {
    const firstId = Types.ObjectId.createFromTime(
      Math.floor(since.getTime() / 1000),
    ).toHexString();
    const row = await this.db.queryOne<{ total: string | number }>(pgSql`
      SELECT count(*)::int AS total
      FROM ${this.records}
      WHERE id >= ${firstId}
    `);
    return Number(row?.total ?? 0);
  }

  async insertRecord(row: NewProblemReportRecord): Promise<void> {
    if (typeof row.route !== 'string') {
      throw new Error(
        'ProblemReportRecord validation failed: route is required',
      );
    }
    const id = row._id.toHexString();
    const now = new Date().toISOString();
    await this.db.execute(pgSql`
      INSERT INTO ${this.records} (
        id, admin_id, route, error_code, request_id, created_at
      ) VALUES (
        ${id},
        ${row.admin_id},
        ${row.route},
        ${row.error_code ?? null},
        ${row.request_id ?? null},
        ${now}::timestamptz
      )
    `);
  }

  async deleteRecord(id: Types.ObjectId): Promise<void> {
    await this.db.execute(pgSql`
      DELETE FROM ${this.records}
      WHERE id = ${id.toHexString()}
    `);
  }
}

function mapSettingsRow(
  row: SettingsSqlRow,
  includeNullEmail: boolean,
): StoredProblemReportSettings {
  const out: StoredProblemReportSettings = { _id: row.id };
  if (row.email !== null) {
    out.email = row.email;
  } else if (includeNullEmail) {
    out.email = null;
  }
  if (row.updated_by !== null) {
    out.updated_by = row.updated_by;
  }
  if (row.created_at_utc !== null) {
    out.createdAt = new Date(row.created_at_utc);
  }
  if (row.updated_at_utc !== null) {
    out.updatedAt = new Date(row.updated_at_utc);
  }
  return out;
}
