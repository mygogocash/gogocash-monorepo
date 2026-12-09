import { Types } from 'mongoose';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeTapReportsPortContract,
  type TapReportsContractHarness,
} from './tap-reports.port.contract';
import { PostgresTapReportsAdapter } from './tap-reports.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[tap-reports postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

const TAPS_TABLE = 'tracking_taps';
const OFFERS_TABLE = 'offers';
const CONVERSIONS_TABLE = 'conversions';
const DROP_COUNTS_TABLE = 'tracking_tap_drop_counts';
const HEX_24 = /^[0-9a-f]{24}$/i;
const SYNTHETIC_MEMBER_HEX = '6551e0000000000000000001';

function asIso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return null;
}

function asObjectIdHex(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).toLowerCase();
  return HEX_24.test(text) ? text : SYNTHETIC_MEMBER_HEX;
}

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): TapReportsContractHarness {
  let nextConvId = 20_000;

  return {
    supportsNonNumericOfferId: false,
    port: () => new PostgresTapReportsAdapter(pool, schema),
    reset: async () => {
      nextConvId = 20_000;
      await pool.query(
        `TRUNCATE "${schema}".${TAPS_TABLE},
                  "${schema}".${OFFERS_TABLE},
                  "${schema}".${CONVERSIONS_TABLE},
                  "${schema}".${DROP_COUNTS_TABLE}`,
      );
    },
    storeTaps: async (rows) => {
      for (const row of rows) {
        await pool.query(
          `INSERT INTO "${schema}".${TAPS_TABLE} (
             id, occurred_at, flow, partner, user_id, offer_id, shop_id,
             countries, result, failure_code
           ) VALUES (
             $1, $2::timestamptz, $3, $4, $5, $6, $7,
             $8::text[], $9, $10
           )`,
          [
            row._id
              ? String(row._id).toLowerCase()
              : new Types.ObjectId().toHexString(),
            asIso(row.occurred_at),
            typeof row.flow === 'string' ? row.flow : null,
            typeof row.partner === 'string' ? row.partner : null,
            asObjectIdHex(row.user_id),
            typeof row.offer_id === 'number' ? row.offer_id : null,
            typeof row.shop_id === 'string' ? row.shop_id : null,
            Array.isArray(row.countries) ? row.countries : null,
            typeof row.result === 'string' ? row.result : null,
            typeof row.failure_code === 'string' ? row.failure_code : null,
          ],
        );
      }
    },
    storeOffers: async (rows) => {
      for (const row of rows) {
        await pool.query(
          `INSERT INTO "${schema}".${OFFERS_TABLE} (
             id, offer_id, source, offer_name, offer_name_display, status
           ) VALUES ($1, $2::bigint, $3, $4, $5, $6)`,
          [
            row._id
              ? String(row._id).toLowerCase()
              : new Types.ObjectId().toHexString(),
            typeof row.offer_id === 'number' ? row.offer_id : null,
            typeof row.source === 'string' ? row.source : null,
            typeof row.offer_name === 'string' ? row.offer_name : null,
            typeof row.offer_name_display === 'string'
              ? row.offer_name_display
              : null,
            typeof row.status === 'string' ? row.status : null,
          ],
        );
      }
    },
    storeConversions: async (rows) => {
      for (const row of rows) {
        const conversionId =
          typeof row.conversion_id === 'number'
            ? row.conversion_id
            : nextConvId++;
        await pool.query(
          `INSERT INTO "${schema}".${CONVERSIONS_TABLE} (
             id, conversion_id, offer_id, catalog_offer_source, catalog_offer_id,
             offer_name, merchant_id, source, aff_sub1, user_id,
             conversion_status, datetime_conversion, currency, sale_amount, payout,
             quest_synthetic_reward
           ) VALUES (
             $1, $2::bigint, $3::bigint, $4, $5::bigint,
             $6, $7::bigint, $8, $9, $10,
             $11, $12::timestamptz, $13, $14::numeric, $15::numeric,
             $16
           )`,
          [
            row._id
              ? String(row._id).toLowerCase()
              : new Types.ObjectId().toHexString(),
            conversionId,
            Number(row.offer_id),
            typeof row.catalog_offer_source === 'string'
              ? row.catalog_offer_source
              : null,
            typeof row.catalog_offer_id === 'number'
              ? row.catalog_offer_id
              : null,
            String(row.offer_name),
            typeof row.merchant_id === 'number' ? row.merchant_id : 1,
            typeof row.source === 'string' ? row.source : null,
            typeof row.aff_sub1 === 'string' ? row.aff_sub1 : null,
            asObjectIdHex(row.user_id),
            typeof row.conversion_status === 'string'
              ? row.conversion_status
              : 'pending',
            asIso(row.datetime_conversion),
            typeof row.currency === 'string' ? row.currency : 'THB',
            typeof row.sale_amount === 'number' ? row.sale_amount : 0,
            typeof row.payout === 'number' ? row.payout : 0,
            typeof row.quest_synthetic_reward === 'boolean'
              ? row.quest_synthetic_reward
              : null,
          ],
        );
      }
    },
    storeDropCount: async (dayKey, count) => {
      await pool.query(
        `INSERT INTO "${schema}".${DROP_COUNTS_TABLE} (id, count, updated_at)
         VALUES ($1, $2::bigint, now())`,
        [dayKey, count],
      );
    },
    brokenPort: () => new PostgresTapReportsAdapter(pool, brokenSchema),
  };
}

describePostgres('PostgresTapReportsAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('tapreports');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${TAPS_TABLE} AS
       SELECT (1 / 0)::text AS id,
              now() AS occurred_at,
              ''::text AS partner,
              0::double precision AS offer_id,
              ''::text AS shop_id,
              ARRAY[]::text[] AS countries,
              ''::text AS result,
              ''::text AS failure_code
       WHERE (1 / 0) = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${OFFERS_TABLE} AS
       SELECT (1 / 0)::text AS id,
              0::bigint AS offer_id,
              ''::text AS source,
              ''::text AS offer_name,
              ''::text AS offer_name_display
       WHERE (1 / 0) = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${CONVERSIONS_TABLE} AS
       SELECT (1 / 0)::text AS id,
              ''::text AS source,
              0::bigint AS offer_id,
              ''::text AS catalog_offer_source,
              0::bigint AS catalog_offer_id,
              ''::text AS offer_name,
              now() AS datetime_conversion,
              false AS quest_synthetic_reward
       WHERE (1 / 0) = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${DROP_COUNTS_TABLE} AS
       SELECT (1 / 0)::text AS id,
              0::bigint AS count,
              now() AS updated_at
       WHERE (1 / 0) = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeTapReportsPortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as PgPoolConnection;
    expect(() => new PostgresTapReportsAdapter(client, 'a"; DROP')).toThrow(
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

    describeTapReportsPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema),
    );
  });
});

describe('PostgresTapReportsAdapter statement_timeout bounds', () => {
  const FROM_TS = new Date('2026-11-14T17:00:00.000Z');
  const WINDOWS = {
    baselineStart: new Date('2026-10-24T17:00:00.000Z'),
    recentStart: new Date('2026-11-07T17:00:00.000Z'),
    recentEnd: new Date('2026-11-14T17:00:00.000Z'),
  };

  it.each<[string, (adapter: PostgresTapReportsAdapter) => Promise<unknown>]>([
    ['hasSuccessTapBefore', (adapter) => adapter.hasSuccessTapBefore(FROM_TS)],
    [
      'successTapWindowCounts',
      (adapter) => adapter.successTapWindowCounts(WINDOWS),
    ],
    [
      'conversionWindowCounts',
      (adapter) => adapter.conversionWindowCounts(WINDOWS),
    ],
    ['offerNamesBounded', (adapter) => adapter.offerNamesBounded([101])],
  ])(
    '%s runs inside a 60000ms transaction-local statement_timeout',
    async (_name, run) => {
      const queries: Array<{ sql: string; values?: unknown[] }> = [];
      const client = {
        query: jest.fn(async (sql: string, values?: unknown[]) => {
          queries.push({ sql, values });
          return { rows: [] };
        }),
        release: jest.fn(),
      };
      const pool = {
        query: jest.fn(),
        connect: jest.fn(async () => client),
      } as unknown as PgPoolConnection;
      const adapter = new PostgresTapReportsAdapter(pool);

      await run(adapter);

      expect(pool.query).not.toHaveBeenCalled();
      expect(queries[0]?.sql).toBe('BEGIN');
      expect(queries[1]).toEqual({
        sql: "SELECT set_config('statement_timeout', $1, true)",
        values: ['60000ms'],
      });
      expect(queries[queries.length - 1]?.sql).toBe('COMMIT');
    },
  );
});
