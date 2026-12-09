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
  QuestReferralProgrammePort,
  type QuestReferralProgrammeRow,
} from './quest-referral-programme.port';

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcCol(col: string, alias: string = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

const PROGRAMME_COLUMNS = pgRaw(
  `id, cash_tag_en, cash_tag_th, cash_lead_en, cash_lead_th,
   cash_body_en, cash_body_th, cash_fine_en, cash_fine_th,
   inviter_reward_percent, inviter_max_cap, inviter_max_conversions,
   friend_purchase_window_days, referral_bonus_enabled, referral_bonus_paused,
   ${utcCol('inviter_bonus_started_at')}, ${utcCol('referral_v2_started_at')},
   ${utcCol('bonus_period_starts_at')}, ${utcCol('bonus_period_ends_at')},
   bonus_period_max_conversions, bonus_period_max_cap,
   singleton_key, updated_by,
   ${utcCol('created_at')}, ${utcCol('updated_at')}, version, extra`,
);

const DECIMAL_KEYS = new Set([
  'inviter_reward_percent',
  'inviter_max_cap',
  'bonus_period_max_cap',
]);

const DATE_KEYS = new Set([
  'inviter_bonus_started_at',
  'referral_v2_started_at',
  'bonus_period_starts_at',
  'bonus_period_ends_at',
]);

const SKIP_KEYS = new Set([
  'id',
  'created_at',
  'updated_at',
  'version',
  'extra',
]);

function mapProgrammeRow(
  row: Record<string, unknown>,
): QuestReferralProgrammeRow {
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(String(row.id)),
  };

  for (const [key, val] of Object.entries(row)) {
    if (SKIP_KEYS.has(key) || val === null) continue;
    if (DECIMAL_KEYS.has(key)) {
      out[key] = Number(val);
    } else if (DATE_KEYS.has(key) && typeof val === 'string') {
      out[key] = new Date(val);
    } else {
      out[key] = val;
    }
  }

  if (typeof row.created_at === 'string') {
    out.createdAt = new Date(row.created_at);
  }
  if (typeof row.updated_at === 'string') {
    out.updatedAt = new Date(row.updated_at);
  }
  if (row.version !== null) {
    out.__v = row.version;
  }
  if (row.extra && typeof row.extra === 'object' && !Array.isArray(row.extra)) {
    for (const [k, v] of Object.entries(row.extra as Record<string, unknown>)) {
      out[k] = v;
    }
  }

  return out as QuestReferralProgrammeRow;
}

/**
 * Direct-`pg` PostgreSQL adapter for `QuestReferralProgrammePort`
 * (`0058_catalog_and_growth_tables.sql` `referralprogrammes`).
 */
export class PostgresQuestReferralProgrammeAdapter extends QuestReferralProgrammePort {
  private readonly db: PgQueryExecutor;
  private readonly table: PgRawSql;

  constructor(pool: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(pool);
    this.table = pgTable('referralprogrammes', schema);
  }

  async readProgramme(): Promise<QuestReferralProgrammeRow | null> {
    const row = await this.db.queryOne<Record<string, unknown>>(pgSql`
      SELECT ${PROGRAMME_COLUMNS}
      FROM ${this.table}
      ORDER BY ctid ASC
      LIMIT 1
    `);
    return row ? mapProgrammeRow(row) : null;
  }
}
