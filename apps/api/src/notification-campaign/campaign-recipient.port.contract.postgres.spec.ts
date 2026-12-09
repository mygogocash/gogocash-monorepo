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
  describeCampaignRecipientPortContract,
  type CampaignRecipientContractHarness,
} from './campaign-recipient.port.contract';
import { PostgresCampaignRecipientAdapter } from './campaign-recipient.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[campaign-recipient postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

const TABLE = 'campaign_recipients';
const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): CampaignRecipientContractHarness {
  const port = () => new PostgresCampaignRecipientAdapter(pool, schema);
  return {
    port,
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
      await port().ensureIndexes();
    },
    stored: async () => {
      const res = await pool.query<{
        id: string;
        campaign_id: string;
        user_id: string;
        send_token: string;
        claimed_at: string;
        dispatch_status: string | null;
        push_status: string | null;
        email_error_kind: string | null;
      }>(
        `SELECT id, campaign_id, user_id, send_token,
                to_char(claimed_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS claimed_at,
                dispatch_status, push_status, email_error_kind
         FROM "${schema}".${TABLE}
         ORDER BY id ASC`,
      );
      return res.rows.map((r) => {
        const out: Record<string, unknown> = {
          _id: new Types.ObjectId(r.id),
          campaign_id: new Types.ObjectId(r.campaign_id),
          user_id: new Types.ObjectId(r.user_id),
          send_token: r.send_token,
          claimed_at: new Date(r.claimed_at),
        };
        if (r.dispatch_status !== null) out.dispatch_status = r.dispatch_status;
        if (r.push_status !== null) out.push_status = r.push_status;
        if (r.email_error_kind !== null) {
          out.email_error_kind = r.email_error_kind;
        }
        return out;
      });
    },
    brokenPort: () => new PostgresCampaignRecipientAdapter(pool, brokenSchema),
    dropIndexes: async () => {
      await pool.query(
        `DROP INDEX IF EXISTS "${schema}".uniq_campaign_recipient`,
      );
    },
    indexes: async () => {
      const res = await pool.query<{ indexname: string }>(
        `SELECT indexname
         FROM pg_indexes
         WHERE schemaname = $1 AND tablename = $2`,
        [schema, TABLE],
      );
      return res.rows.map((r) => {
        if (r.indexname === 'uniq_campaign_recipient') {
          return {
            name: 'uniq_campaign_recipient',
            key: { campaign_id: 1, user_id: 1 },
            unique: true,
          };
        }
        return {
          name: r.indexname === `${TABLE}_pkey` ? '_id_' : r.indexname,
          key: { _id: 1 },
        };
      });
    },
  };
}

describePostgres('PostgresCampaignRecipientAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('recipients');
    brokenSchema = await server.createSchema('recipientsbroken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${TABLE} AS
       SELECT ''::text AS id,
              ''::text AS campaign_id,
              ''::text AS user_id,
              ''::text AS send_token,
              now() AS claimed_at,
              ''::text AS dispatch_status,
              ''::text AS push_status,
              ''::text AS email_error_kind
       WHERE (1 / 0) = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeCampaignRecipientPortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as PgConnection;
    expect(
      () => new PostgresCampaignRecipientAdapter(client, 'a"; DROP'),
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

    describeCampaignRecipientPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema),
    );
  });
});
