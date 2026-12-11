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
  describeTrackingTapPortContract,
  type TrackingTapContractHarness,
} from './tracking-tap.port.contract';
import { PostgresTrackingTapAdapter } from './tracking-tap.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[tracking-tap postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

const TAPS_TABLE = 'tracking_taps';
const OFFERS_TABLE = 'offers';
const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

function reviveOrders(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw;
  return raw.map((entry) => {
    if (entry === null || typeof entry !== 'object') return entry;
    const item = entry as Record<string, unknown>;
    if (typeof item.at === 'string') {
      const parsed = new Date(item.at);
      if (!Number.isNaN(parsed.getTime())) {
        return { ...item, at: parsed };
      }
    }
    return item;
  });
}

function asIso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return null;
}

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): TrackingTapContractHarness {
  return {
    port: () => new PostgresTrackingTapAdapter(pool, schema),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".${TAPS_TABLE}, "${schema}".${OFFERS_TABLE}`,
      );
    },
    stored: async () => {
      const res = await pool.query<Record<string, unknown>>(
        `SELECT id,
                to_char(occurred_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS occurred_at,
                flow, partner, user_id, offer_id, merchant_id, shop_id,
                countries, result, failure_code, http_status, upstream_status,
                latency_ms, client_platform, client_version,
                to_char(expires_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS expires_at,
                retention_orders, retention_hold, retention_version
         FROM "${schema}".${TAPS_TABLE}
         ORDER BY id`,
      );
      return res.rows.map((row) => {
        const out: Record<string, unknown> = {
          _id: new Types.ObjectId(String(row.id)),
        };
        const put = (k: string, v: unknown) => {
          if (v !== null && v !== undefined) out[k] = v;
        };
        if (typeof row.occurred_at === 'string') {
          out.occurred_at = new Date(row.occurred_at);
        }
        put('flow', row.flow);
        put('partner', row.partner);
        if (typeof row.user_id === 'string') {
          out.user_id = new Types.ObjectId(row.user_id);
        }
        put('offer_id', row.offer_id);
        put('merchant_id', row.merchant_id);
        put('shop_id', row.shop_id);
        put('countries', row.countries);
        put('result', row.result);
        put('failure_code', row.failure_code);
        put('http_status', row.http_status);
        put('upstream_status', row.upstream_status);
        put('latency_ms', row.latency_ms);
        put('client_platform', row.client_platform);
        put('client_version', row.client_version);
        if (typeof row.expires_at === 'string') {
          out.expires_at = new Date(row.expires_at);
        }
        if (
          row.retention_orders !== null &&
          row.retention_orders !== undefined
        ) {
          out.retention_orders = reviveOrders(row.retention_orders);
        }
        put('retention_hold', row.retention_hold);
        put('retention_version', row.retention_version);
        return out;
      });
    },
    seed: async (rows) => {
      for (const row of rows) {
        await pool.query(
          `INSERT INTO "${schema}".${TAPS_TABLE} (
             id, occurred_at, flow, partner, user_id, offer_id, merchant_id,
             shop_id, countries, result, failure_code, http_status,
             upstream_status, latency_ms, client_platform, client_version,
             expires_at, retention_orders, retention_hold, retention_version
           ) VALUES (
             $1, $2::timestamptz, $3, $4, $5, $6, $7,
             $8, $9::text[], $10, $11, $12,
             $13, $14, $15, $16,
             $17::timestamptz, $18::jsonb, $19, $20
           )`,
          [
            String(row._id).toLowerCase(),
            asIso(row.occurred_at),
            row.flow ?? null,
            row.partner ?? null,
            row.user_id ? String(row.user_id).toLowerCase() : null,
            typeof row.offer_id === 'number' ? row.offer_id : null,
            typeof row.merchant_id === 'number' ? row.merchant_id : null,
            row.shop_id ?? null,
            Array.isArray(row.countries) ? row.countries : null,
            row.result ?? null,
            row.failure_code ?? null,
            typeof row.http_status === 'number' ? row.http_status : null,
            typeof row.upstream_status === 'number'
              ? row.upstream_status
              : null,
            typeof row.latency_ms === 'number' ? row.latency_ms : null,
            row.client_platform ?? null,
            row.client_version ?? null,
            asIso(row.expires_at),
            row.retention_orders !== undefined
              ? JSON.stringify(row.retention_orders)
              : null,
            typeof row.retention_hold === 'boolean' ? row.retention_hold : null,
            typeof row.retention_version === 'number'
              ? row.retention_version
              : null,
          ],
        );
      }
    },
    seedOffers: async (rows) => {
      for (const row of rows) {
        await pool.query(
          `INSERT INTO "${schema}".${OFFERS_TABLE} (
             id, source, offer_id, countries_iso
           ) VALUES ($1, $2, $3::bigint, $4::jsonb)`,
          [
            row._id
              ? String(row._id).toLowerCase()
              : new Types.ObjectId().toHexString(),
            row.source ?? null,
            typeof row.offer_id === 'number' ? row.offer_id : null,
            row.countries_iso !== undefined
              ? JSON.stringify(row.countries_iso)
              : null,
          ],
        );
      }
    },
    brokenPort: () => new PostgresTrackingTapAdapter(pool, brokenSchema),
  };
}

describePostgres('PostgresTrackingTapAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('taps');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${TAPS_TABLE} AS
       SELECT (1 / 0)::text AS id,
              now() AS occurred_at,
              ''::text AS flow,
              ''::text AS partner,
              ''::text AS user_id,
              0::double precision AS offer_id,
              0::double precision AS merchant_id,
              ''::text AS shop_id,
              ARRAY[]::text[] AS countries,
              ''::text AS result,
              ''::text AS failure_code,
              0::double precision AS http_status,
              0::double precision AS upstream_status,
              0::double precision AS latency_ms,
              ''::text AS client_platform,
              ''::text AS client_version,
              now() AS expires_at,
              '[]'::jsonb AS retention_orders,
              false AS retention_hold,
              0::double precision AS retention_version`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${OFFERS_TABLE} AS
       SELECT (1 / 0)::text AS id,
              ''::text AS source,
              0::bigint AS offer_id,
              '[]'::jsonb AS countries_iso`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeTrackingTapPortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as PgPoolConnection;
    expect(() => new PostgresTrackingTapAdapter(client, 'a"; DROP')).toThrow(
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

    describeTrackingTapPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema),
    );
  });
});
