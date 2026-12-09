import type { Pool } from 'pg';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeFxPortContract } from './fx.port.contract';
import { PostgresFxAdapter } from './fx.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[fx postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const SNAPSHOTS = 'fx_rate_snapshots';
const HEALTH = 'fx_source_health';
const UTC_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

type StoredSnapshotRow = {
  id: string;
  rates: Record<string, number>;
  fetched_at_utc: string;
  source: string;
  bot_day: string | null;
  bot_day_is_null: boolean | null;
};

type StoredHealthRow = {
  id: string;
  failing_since_utc: string;
  last_failed_at_utc: string;
  refused_pairs: string[] | null;
};

describePostgres('PostgresFxAdapter on PostgreSQL 19 (0051)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('fxpg');
    brokenSchema = await server.createSchema('fxpgbroken');
    pool = server.newPool(2);
    await applyMigrationFile(pool, '0005_core_users.sql', schema);
    await applyMigrationFile(
      pool,
      '0051_platform_ops_and_misc_tables.sql',
      schema,
    );
    await pool.query(`
      CREATE VIEW "${brokenSchema}".${SNAPSHOTS} AS
      SELECT ''::text AS id,
             '{}'::jsonb AS rates,
             now() AS fetched_at,
             ''::text AS source,
             NULL::text AS bot_day,
             NULL::boolean AS bot_day_is_null
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1
    `);
    await pool.query(`
      CREATE VIEW "${brokenSchema}".${HEALTH} AS
      SELECT ''::text AS id,
             now() AS failing_since,
             now() AS last_failed_at,
             NULL::text[] AS refused_pairs,
             now() AS created_at,
             now() AS updated_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1
    `);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeFxPortContract('PostgreSQL', () => ({
    port: () => new PostgresFxAdapter(pool, schema),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".${SNAPSHOTS}, "${schema}".${HEALTH}`,
      );
    },
    storedSnapshots: async () => {
      const result = await pool.query<StoredSnapshotRow>(`
        SELECT id, rates,
               to_char(fetched_at AT TIME ZONE 'UTC', '${UTC_FMT}') AS fetched_at_utc,
               source, bot_day, bot_day_is_null
        FROM "${schema}".${SNAPSHOTS}
        ORDER BY id
      `);
      return result.rows.map((row) => ({
        _id: row.id,
        rates: { ...row.rates },
        fetched_at: new Date(row.fetched_at_utc),
        source: row.source,
        ...(row.bot_day !== null
          ? { bot_day: row.bot_day }
          : row.bot_day_is_null === true
            ? { bot_day: null }
            : {}),
      }));
    },
    storedHealth: async () => {
      const result = await pool.query<StoredHealthRow>(`
        SELECT id,
               to_char(failing_since AT TIME ZONE 'UTC', '${UTC_FMT}') AS failing_since_utc,
               to_char(last_failed_at AT TIME ZONE 'UTC', '${UTC_FMT}') AS last_failed_at_utc,
               refused_pairs
        FROM "${schema}".${HEALTH}
        ORDER BY id
      `);
      return result.rows.map((row) => ({
        _id: row.id,
        failing_since: new Date(row.failing_since_utc),
        last_failed_at: new Date(row.last_failed_at_utc),
        ...(row.refused_pairs !== null
          ? { refused_pairs: [...row.refused_pairs] }
          : {}),
      }));
    },
    brokenPort: () => new PostgresFxAdapter(pool, brokenSchema),
  }));

  describeZones(`FxPort on PostgreSQL with server TimeZone=${ZONE}`, () => {
    let zonePool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query<{ name: string }>(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = current.rows[0].name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonePool = server.newPool(2);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    it('round-trips snapshot fetched_at and health timestamps in UTC', async () => {
      await zonePool.query(
        `TRUNCATE "${schema}".${SNAPSHOTS}, "${schema}".${HEALTH}`,
      );
      const fetchedAt = new Date('2026-11-15T05:12:34.567Z');
      const adapter = new PostgresFxAdapter(zonePool, schema);
      await adapter.upsertSnapshotIfOlder('THB', {
        rates: { USD: 0.03 },
        fetched_at: fetchedAt,
        source: 'bot',
        bot_day: '2026-11-15',
      });
      const snap = await adapter.findSnapshot('THB');
      expect(snap?.fetched_at).toEqual(fetchedAt);

      const health = await adapter.noteHealthFailure('bot', fetchedAt);
      expect(health?.failing_since).toEqual(fetchedAt);
      expect(health?.last_failed_at).toEqual(fetchedAt);
    });
  });

  it('short-circuits empty inputs and deduplicates repeated ids/pairs on refusal clears', async () => {
    const broken = new PostgresFxAdapter(pool, brokenSchema);
    await expect(broken.removeRefusedPairs([], ['USD:VND'])).resolves.toBe(0);
    await expect(broken.removeRefusedPairs(['bot'], [])).resolves.toBe(0);
    await expect(
      broken.deleteClearedRefusals([], new Date('2026-11-15T05:12:34.567Z')),
    ).resolves.toBeUndefined();

    const adapter = new PostgresFxAdapter(pool, schema);
    const at = new Date('2026-11-15T06:00:00.000Z');
    await adapter.noteHealthRefusal(
      'fallback-fx-refused:THB',
      ['THB:USD', 'THB:EUR'],
      at,
    );
    await expect(
      adapter.removeRefusedPairs(
        ['fallback-fx-refused:THB', 'fallback-fx-refused:THB'],
        ['THB:USD', 'THB:USD', 'THB:EUR'],
      ),
    ).resolves.toBe(1);
    await adapter.deleteClearedRefusals(
      ['fallback-fx-refused:THB', 'fallback-fx-refused:THB'],
      at,
    );
    const cleared = await pool.query(
      `SELECT id FROM "${schema}".${HEALTH} WHERE id = 'fallback-fx-refused:THB'`,
    );
    expect(cleared.rows).toHaveLength(0);
  });
});
