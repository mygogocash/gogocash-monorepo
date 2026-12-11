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
  describeCampaignOutboxPortContract,
  type CampaignOutboxContractHarness,
} from './campaign-outbox.port.contract';
import { PostgresCampaignOutboxAdapter } from './campaign-outbox.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[campaign-outbox postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

const TABLE = 'campaign_outbox';
const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

const DECLARED_INDEXES = [
  'uniq_campaign_outbox_idempotency_key',
  'campaign_outbox_dispatch',
  'campaign_outbox_by_campaign',
  'campaign_outbox_retention',
] as const;

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): CampaignOutboxContractHarness {
  const port = () => new PostgresCampaignOutboxAdapter(pool, schema);
  return {
    supportsArbitrarySeedShapes: false,
    port,
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
      await port().ensureIndexes();
    },
    seed: async (rows) => {
      const ids: Types.ObjectId[] = [];
      for (const item of rows) {
        const id = new Types.ObjectId();
        ids.push(id);
        const campaignId = (
          item.campaign_id ?? new Types.ObjectId()
        ).toHexString();
        const idempotencyKey =
          item.idempotency_key ?? `seed:${id.toHexString()}`;
        await pool.query(
          `INSERT INTO "${schema}".${TABLE} (
             id, campaign_id, send_token, batch_number, cursor_after,
             idempotency_key, status, attempts, lease_token,
             lease_expires_at, available_at, completed_at, dispatched,
             error_class, created_at
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6, $7, $8, $9,
             $10::timestamptz, $11::timestamptz, $12::timestamptz, $13,
             $14, $15::timestamptz
           )`,
          [
            id.toHexString(),
            campaignId,
            item.send_token ?? 'send-1',
            item.batch_number ?? 1,
            item.cursor_after ?? null,
            idempotencyKey,
            item.status,
            item.attempts ?? 0,
            item.lease_token ?? null,
            item.lease_expires_at ? item.lease_expires_at.toISOString() : null,
            (item.available_at ?? new Date()).toISOString(),
            item.completed_at ? item.completed_at.toISOString() : null,
            item.dispatched ?? null,
            item.error_class ?? null,
            item.createdAt ? item.createdAt.toISOString() : null,
          ],
        );
      }
      return ids;
    },
    stored: async () => {
      const res = await pool.query<{
        id: string;
        campaign_id: string;
        send_token: string;
        batch_number: number;
        cursor_after: string | null;
        idempotency_key: string;
        status: string;
        attempts: number;
        lease_token: string | null;
        lease_expires_at: string | null;
        available_at: string;
        completed_at: string | null;
        dispatched: number | null;
        error_class: string | null;
        created_at: string | null;
        updated_at: string | null;
      }>(
        `SELECT id, campaign_id, send_token, batch_number, cursor_after,
                idempotency_key, status, attempts, lease_token,
                to_char(lease_expires_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS lease_expires_at,
                to_char(available_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS available_at,
                to_char(completed_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS completed_at,
                dispatched, error_class,
                to_char(created_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS created_at,
                to_char(updated_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS updated_at
         FROM "${schema}".${TABLE}
         ORDER BY id ASC`,
      );
      return res.rows.map((r) => {
        const out: Record<string, unknown> = {
          _id: new Types.ObjectId(r.id),
          campaign_id: new Types.ObjectId(r.campaign_id),
          send_token: r.send_token,
          batch_number: Number(r.batch_number),
          idempotency_key: r.idempotency_key,
          status: r.status,
          attempts: Number(r.attempts),
          available_at: new Date(r.available_at),
        };
        if (r.cursor_after !== null) out.cursor_after = r.cursor_after;
        if (r.lease_token !== null) out.lease_token = r.lease_token;
        if (r.lease_expires_at !== null) {
          out.lease_expires_at = new Date(r.lease_expires_at);
        }
        if (r.completed_at !== null) {
          out.completed_at = new Date(r.completed_at);
        }
        if (r.dispatched !== null) out.dispatched = Number(r.dispatched);
        if (r.error_class !== null) out.error_class = r.error_class;
        if (r.created_at !== null) out.createdAt = new Date(r.created_at);
        if (r.updated_at !== null) out.updatedAt = new Date(r.updated_at);
        return out;
      });
    },
    brokenPort: () => new PostgresCampaignOutboxAdapter(pool, brokenSchema),
    dropIndexes: async () => {
      for (const indexName of DECLARED_INDEXES) {
        await pool.query(`DROP INDEX IF EXISTS "${schema}".${indexName}`);
      }
    },
    indexNames: async () => {
      const res = await pool.query<{ indexname: string }>(
        `SELECT indexname
         FROM pg_indexes
         WHERE schemaname = $1 AND tablename = $2`,
        [schema, TABLE],
      );
      return res.rows.map((r) =>
        r.indexname === `${TABLE}_pkey` ? '_id_' : r.indexname,
      );
    },
  };
}

describePostgres('PostgresCampaignOutboxAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('outbox');
    brokenSchema = await server.createSchema('outboxbroken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${TABLE} AS
       SELECT ''::text AS id,
              ''::text AS campaign_id,
              ''::text AS send_token,
              1::integer AS batch_number,
              ''::text AS cursor_after,
              ''::text AS idempotency_key,
              'retryable'::text AS status,
              0::integer AS attempts,
              ''::text AS lease_token,
              now() AS lease_expires_at,
              now() AS available_at,
              now() AS completed_at,
              0::integer AS dispatched,
              ''::text AS error_class,
              now() AS created_at,
              now() AS updated_at
       WHERE (1 / 0) = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeCampaignOutboxPortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as PgConnection;
    expect(() => new PostgresCampaignOutboxAdapter(client, 'a"; DROP')).toThrow(
      /schema name/,
    );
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

    describeCampaignOutboxPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema),
    );
  });
});
