import { Types } from 'mongoose';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeCampaignInboxCursorPortContract,
  type CampaignInboxCursorContractHarness,
} from './campaign-inbox-cursor.port.contract';
import { PostgresCampaignInboxCursorAdapter } from './campaign-inbox-cursor.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[campaign-inbox-cursor postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

const TABLE = 'campaign_inbox_cursors';
const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): CampaignInboxCursorContractHarness {
  return {
    port: () => new PostgresCampaignInboxCursorAdapter(pool, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    },
    store: async (cursor) => {
      const id = (cursor._id ?? new Types.ObjectId()).toHexString();
      await pool.query(
        `INSERT INTO "${schema}".${TABLE} (
           id, user_id, read_through_at, created_at, updated_at
         ) VALUES ($1, $2, $3::timestamptz, $4::timestamptz, $5::timestamptz)`,
        [
          id,
          cursor.user_id.toHexString(),
          cursor.read_through_at.toISOString(),
          cursor.createdAt.toISOString(),
          cursor.updatedAt.toISOString(),
        ],
      );
    },
    storedUsers: async () => {
      const res = await pool.query<{ user_id: string }>(
        `SELECT user_id FROM "${schema}".${TABLE} ORDER BY id ASC`,
      );
      return res.rows.map((r) => new Types.ObjectId(r.user_id));
    },
    storedReadThrough: async (user) => {
      const res = await pool.query<{ read_through_at: string }>(
        `SELECT to_char(read_through_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS read_through_at
         FROM "${schema}".${TABLE}
         WHERE user_id = $1`,
        [user.toHexString()],
      );
      const row = res.rows[0];
      return row ? new Date(row.read_through_at) : null;
    },
    brokenPort: () =>
      new PostgresCampaignInboxCursorAdapter(pool, brokenSchema),
  };
}

describePostgres('PostgresCampaignInboxCursorAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('inboxcursor');
    brokenSchema = await server.createSchema('inboxcursorbroken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${TABLE} AS
       SELECT ''::text AS id,
              ''::text AS user_id,
              now() AS read_through_at,
              now() AS created_at,
              now() AS updated_at
       WHERE (1 / 0) = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeCampaignInboxCursorPortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as PgConnection;
    expect(
      () => new PostgresCampaignInboxCursorAdapter(client, 'a"; DROP'),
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

    describeCampaignInboxCursorPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema),
    );
  });
});
