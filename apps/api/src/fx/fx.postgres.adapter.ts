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
  FxPort,
  type FxSnapshotUpsertResult,
  type FxSnapshotWrite,
  type StoredFxHealth,
  type StoredFxSnapshot,
} from './fx.port';

const FX_HEALTH_GAP_MS = 6 * 60 * 60 * 1000;

const SNAPSHOT_SELECT = pgRaw(
  `id, rates,
   to_char(fetched_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS fetched_at_utc,
   source, bot_day, bot_day_is_null`,
);

const HEALTH_SELECT = pgRaw(
  `id,
   to_char(failing_since AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS failing_since_utc,
   to_char(last_failed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_failed_at_utc,
   refused_pairs`,
);

type SnapshotSqlRow = {
  id: string;
  rates: Record<string, number>;
  fetched_at_utc: string;
  source: string;
  bot_day: string | null;
  bot_day_is_null: boolean | null;
};

type HealthSqlRow = {
  id: string;
  failing_since_utc: string;
  last_failed_at_utc: string;
  refused_pairs: string[] | null;
};

/**
 * `FxPort` on PostgreSQL through direct `pg` (`pg-sql.ts`), backed by
 * `fx_rate_snapshots` and `fx_source_health`
 * (`0051_platform_ops_and_misc_tables.sql`).
 */
export class PostgresFxAdapter extends FxPort {
  private readonly db: PgQueryExecutor;
  private readonly snapshots: PgRawSql;
  private readonly health: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.snapshots = pgTable('fx_rate_snapshots', schema);
    this.health = pgTable('fx_source_health', schema);
  }

  async findSnapshot(id: string): Promise<StoredFxSnapshot | null> {
    const row = await this.db.queryOne<SnapshotSqlRow>(pgSql`
      SELECT ${SNAPSHOT_SELECT}
      FROM ${this.snapshots}
      WHERE id = ${id}
    `);
    return row ? mapSnapshotRow(row) : null;
  }

  async upsertSnapshotIfOlder(
    id: string,
    write: FxSnapshotWrite,
  ): Promise<FxSnapshotUpsertResult> {
    const botDay = write.bot_day ?? null;
    const botDayIsNull = write.bot_day === null ? true : null;
    const rows = await this.db.query<{ id: string }>(pgSql`
      INSERT INTO ${this.snapshots} (
        id, rates, fetched_at, source, bot_day, bot_day_is_null
      ) VALUES (
        ${id},
        ${JSON.stringify(write.rates)}::jsonb,
        ${write.fetched_at.toISOString()}::timestamptz,
        ${write.source},
        ${botDay},
        ${botDayIsNull}
      )
      ON CONFLICT (id) DO UPDATE SET
        rates = EXCLUDED.rates,
        fetched_at = EXCLUDED.fetched_at,
        source = EXCLUDED.source,
        bot_day = EXCLUDED.bot_day,
        bot_day_is_null = EXCLUDED.bot_day_is_null
      WHERE ${this.snapshots}.fetched_at < EXCLUDED.fetched_at
      RETURNING id
    `);
    return rows.length > 0 ? 'stored' : 'duplicate';
  }

  async deleteHealth(id: string): Promise<void> {
    await this.db.execute(pgSql`
      DELETE FROM ${this.health}
      WHERE id = ${id}
    `);
  }

  async noteHealthFailure(
    id: string,
    at: Date,
  ): Promise<StoredFxHealth | null> {
    const now = new Date().toISOString();
    const quietSince = new Date(at.getTime() - FX_HEALTH_GAP_MS).toISOString();
    const row = await this.db.queryOne<HealthSqlRow>(pgSql`
      INSERT INTO ${this.health} (
        id, failing_since, last_failed_at, created_at, updated_at
      ) VALUES (
        ${id},
        ${at.toISOString()}::timestamptz,
        ${at.toISOString()}::timestamptz,
        ${now}::timestamptz,
        ${now}::timestamptz
      )
      ON CONFLICT (id) DO UPDATE SET
        failing_since = CASE
          WHEN ${this.health}.last_failed_at < ${quietSince}::timestamptz
            THEN EXCLUDED.failing_since
          ELSE LEAST(${this.health}.failing_since, EXCLUDED.failing_since)
        END,
        last_failed_at = GREATEST(${this.health}.last_failed_at, EXCLUDED.last_failed_at),
        updated_at = EXCLUDED.updated_at
      RETURNING ${HEALTH_SELECT}
    `);
    return row ? mapHealthRow(row) : null;
  }

  async noteHealthRefusal(
    id: string,
    pairs: readonly string[],
    at: Date,
  ): Promise<StoredFxHealth | null> {
    const uniquePairs = Array.from(new Set(pairs));
    const now = new Date().toISOString();
    const quietSince = new Date(at.getTime() - FX_HEALTH_GAP_MS).toISOString();
    const row = await this.db.queryOne<HealthSqlRow>(pgSql`
      INSERT INTO ${this.health} (
        id, failing_since, last_failed_at, refused_pairs, created_at, updated_at
      ) VALUES (
        ${id},
        ${at.toISOString()}::timestamptz,
        ${at.toISOString()}::timestamptz,
        ${uniquePairs}::text[],
        ${now}::timestamptz,
        ${now}::timestamptz
      )
      ON CONFLICT (id) DO UPDATE SET
        refused_pairs = CASE
          WHEN ${this.health}.last_failed_at < ${quietSince}::timestamptz
            THEN EXCLUDED.refused_pairs
          ELSE ARRAY(
            SELECT DISTINCT x
            FROM unnest(
              coalesce(${this.health}.refused_pairs, ARRAY[]::text[]) ||
              EXCLUDED.refused_pairs
            ) AS t(x)
          )
        END,
        failing_since = CASE
          WHEN ${this.health}.last_failed_at < ${quietSince}::timestamptz
            THEN EXCLUDED.failing_since
          ELSE LEAST(${this.health}.failing_since, EXCLUDED.failing_since)
        END,
        last_failed_at = GREATEST(${this.health}.last_failed_at, EXCLUDED.last_failed_at),
        updated_at = EXCLUDED.updated_at
      RETURNING ${HEALTH_SELECT}
    `);
    return row ? mapHealthRow(row) : null;
  }

  async removeRefusedPairs(
    ids: readonly string[],
    pairs: readonly string[],
  ): Promise<number> {
    const idList = [...new Set(ids)];
    const pairList = [...new Set(pairs)];
    if (idList.length === 0 || pairList.length === 0) return 0;
    return this.db.execute(pgSql`
      UPDATE ${this.health}
      SET refused_pairs = ARRAY(
        SELECT x
        FROM unnest(coalesce(refused_pairs, ARRAY[]::text[])) AS t(x)
        WHERE NOT (x = ANY(${pairList}::text[]))
      )
      WHERE id = ANY(${idList}::text[])
        AND refused_pairs && ${pairList}::text[]
    `);
  }

  async deleteClearedRefusals(ids: readonly string[], at: Date): Promise<void> {
    const idList = [...new Set(ids)];
    if (idList.length === 0) return;
    await this.db.execute(pgSql`
      DELETE FROM ${this.health}
      WHERE id = ANY(${idList}::text[])
        AND refused_pairs IS NOT NULL
        AND cardinality(refused_pairs) = 0
        AND last_failed_at <= ${at.toISOString()}::timestamptz
    `);
  }
}

function mapSnapshotRow(row: SnapshotSqlRow): StoredFxSnapshot {
  const out: StoredFxSnapshot = {
    _id: row.id,
    rates: { ...row.rates },
    fetched_at: new Date(row.fetched_at_utc),
    source: row.source,
  };
  if (row.bot_day !== null) {
    out.bot_day = row.bot_day;
  } else if (row.bot_day_is_null === true) {
    out.bot_day = null;
  }
  return out;
}

function mapHealthRow(row: HealthSqlRow): StoredFxHealth {
  const out: StoredFxHealth = {
    _id: row.id,
    failing_since: new Date(row.failing_since_utc),
    last_failed_at: new Date(row.last_failed_at_utc),
  };
  if (row.refused_pairs !== null) {
    out.refused_pairs = [...row.refused_pairs];
  }
  return out;
}
