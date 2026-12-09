import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeTrackingTapDropCountPortContract,
  type TrackingTapDropCountContractHarness,
} from './tracking-tap-drop-count.port.contract';
import { PostgresTrackingTapDropCountAdapter } from './tracking-tap-drop-count.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[tracking-tap-drop-count postgres spec] skipped: ${skipReason}`,
  );
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

const TABLE = 'tracking_tap_drop_counts';
const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): TrackingTapDropCountContractHarness {
  return {
    port: () => new PostgresTrackingTapDropCountAdapter(pool, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    },
    stored: async () => {
      const res = await pool.query<{
        id: string;
        count: string | number;
        updated_at: string;
      }>(
        `SELECT id,
                count,
                to_char(updated_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS updated_at
         FROM "${schema}".${TABLE}
         ORDER BY id`,
      );
      return res.rows.map((row) => ({
        day: row.id,
        count: Number(row.count),
        updatedAt: new Date(row.updated_at),
      }));
    },
    brokenPort: () =>
      new PostgresTrackingTapDropCountAdapter(pool, brokenSchema),
  };
}

describePostgres('PostgresTrackingTapDropCountAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('tapdrops');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${TABLE} AS
       SELECT (1 / 0)::text AS id,
              0::bigint AS count,
              now() AS updated_at`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeTrackingTapDropCountPortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as PgPoolConnection;
    expect(
      () => new PostgresTrackingTapDropCountAdapter(client, 'a"; DROP'),
    ).toThrow(/schema name/);
  });

  describeZones(`with the database TimeZone ${ZONE}`, () => {
    let zonePool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = (current.rows[0] as { name: string }).name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonePool = server.newPool();
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeTrackingTapDropCountPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema),
    );
  });
});
