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
  describeCampaignInboxItemPortContract,
  type CampaignInboxItemContractHarness,
} from './campaign-inbox-item.port.contract';
import { PostgresCampaignInboxItemAdapter } from './campaign-inbox-item.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[campaign-inbox-item postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

const TABLE = 'campaign_inbox_items';
const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): CampaignInboxItemContractHarness {
  return {
    port: () => new PostgresCampaignInboxItemAdapter(pool, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    },
    store: async (item) => {
      const id = (item._id ?? new Types.ObjectId()).toHexString();
      await pool.query(
        `INSERT INTO "${schema}".${TABLE} (
           id, user_id, campaign_id, created_at
         ) VALUES ($1, $2, $3, $4::timestamptz)`,
        [
          id,
          item.user_id.toHexString(),
          item.campaign_id.toHexString(),
          item.created_at.toISOString(),
        ],
      );
    },
    stored: async () => {
      const res = await pool.query<{ user_id: string; campaign_id: string }>(
        `SELECT user_id, campaign_id FROM "${schema}".${TABLE} ORDER BY id ASC`,
      );
      return res.rows.map((r) => ({
        user_id: new Types.ObjectId(r.user_id),
        campaign_id: new Types.ObjectId(r.campaign_id),
      }));
    },
    storedWithTime: async () => {
      const res = await pool.query<{
        user_id: string;
        campaign_id: string;
        created_at: string;
      }>(
        `SELECT user_id, campaign_id,
                to_char(created_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS created_at
         FROM "${schema}".${TABLE}
         ORDER BY id ASC`,
      );
      return res.rows.map((r) => ({
        user_id: new Types.ObjectId(r.user_id),
        campaign_id: new Types.ObjectId(r.campaign_id),
        created_at: new Date(r.created_at),
      }));
    },
    brokenPort: () => new PostgresCampaignInboxItemAdapter(pool, brokenSchema),
  };
}

describePostgres('PostgresCampaignInboxItemAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('inboxitem');
    brokenSchema = await server.createSchema('inboxitembroken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${TABLE} AS
       SELECT ''::text AS id,
              ''::text AS user_id,
              ''::text AS campaign_id,
              now() AS created_at
       WHERE (1 / 0) = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeCampaignInboxItemPortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as PgConnection;
    expect(
      () => new PostgresCampaignInboxItemAdapter(client, 'a"; DROP'),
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

    describeCampaignInboxItemPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema),
    );
  });
});
