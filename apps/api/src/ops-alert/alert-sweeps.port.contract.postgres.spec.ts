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
  describeAlertSweepsPortContract,
  type AlertSweepsContractHarness,
} from './alert-sweeps.port.contract';
import { PostgresAlertSweepsAdapter } from './alert-sweeps.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[alert-sweeps postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

const OFFERS_TABLE = 'offers';
const RESERVATIONS_TABLE = 'affiliate_mint_reservations';
const CONVERSIONS_TABLE = 'conversions';
const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

function asIso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return null;
}

function presenceKind(
  row: Record<string, unknown>,
  key: string,
): 'value' | 'null' | null {
  if (!(key in row) || row[key] === undefined) return null;
  return row[key] === null ? 'null' : 'value';
}

function presenceRaw(row: Record<string, unknown>, key: string): string | null {
  if (key in row && row[key] === null) return 'null';
  return null;
}

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): AlertSweepsContractHarness {
  let nextConvId = 10_000;

  return {
    supportsMissingConversionOfferId: false,
    supportsMissingConversionOfferName: false,
    port: () => new PostgresAlertSweepsAdapter(pool, schema),
    reset: async () => {
      nextConvId = 10_000;
      await pool.query(
        `TRUNCATE "${schema}".${OFFERS_TABLE},
                  "${schema}".${RESERVATIONS_TABLE},
                  "${schema}".${CONVERSIONS_TABLE}`,
      );
    },
    storeOffers: async (rows) => {
      for (const row of rows) {
        await pool.query(
          `INSERT INTO "${schema}".${OFFERS_TABLE} (
             id, offer_id, merchant_id, offer_name, offer_name_display,
             source, status, ops_alerted_at, brand_id, created_at, updated_at
           ) VALUES (
             $1, $2::bigint, $3::bigint, $4, $5,
             $6, $7, $8::timestamptz, $9, $10::timestamptz, $11::timestamptz
           )`,
          [
            String(row._id).toLowerCase(),
            typeof row.offer_id === 'number' ? row.offer_id : null,
            typeof row.merchant_id === 'number' ? row.merchant_id : null,
            typeof row.offer_name === 'string' ? row.offer_name : null,
            typeof row.offer_name_display === 'string'
              ? row.offer_name_display
              : null,
            typeof row.source === 'string' ? row.source : null,
            typeof row.status === 'string' ? row.status : null,
            asIso(row.ops_alerted_at),
            row.brand_id ? String(row.brand_id).toLowerCase() : null,
            asIso(row.createdAt),
            asIso(row.updatedAt),
          ],
        );
      }
    },
    storeReservations: async (rows) => {
      for (const row of rows) {
        await pool.query(
          `INSERT INTO "${schema}".${RESERVATIONS_TABLE} (
             id,
             source, source_kind, source_raw,
             user_id, user_id_kind, user_id_raw,
             offer_id, offer_id_kind, offer_id_raw,
             merchant_id, merchant_id_kind, merchant_id_raw,
             destination_hash, destination_hash_kind, destination_hash_raw,
             destination_url, destination_url_kind, destination_url_raw,
             status, owner_token, attempt_token,
             lease_expires_at, lease_expires_at_kind, lease_expires_at_raw,
             created_at, updated_at, ops_alerted_at
           ) VALUES (
             $1,
             $2, $3, $4::jsonb,
             $5, $6, $7::jsonb,
             $8::numeric, $9, $10::jsonb,
             $11::numeric, $12, $13::jsonb,
             $14, $15, $16::jsonb,
             $17, $18, $19::jsonb,
             $20, $21, $22,
             $23::timestamptz, $24, $25::jsonb,
             $26::timestamptz, $27::timestamptz, $28::timestamptz
           )`,
          [
            String(row._id),
            typeof row.source === 'string' ? row.source : null,
            presenceKind(row, 'source'),
            presenceRaw(row, 'source'),
            row.user_id ? String(row.user_id).toLowerCase() : null,
            presenceKind(row, 'user_id'),
            presenceRaw(row, 'user_id'),
            typeof row.offer_id === 'number' ? row.offer_id : null,
            presenceKind(row, 'offer_id'),
            presenceRaw(row, 'offer_id'),
            typeof row.merchant_id === 'number' ? row.merchant_id : null,
            presenceKind(row, 'merchant_id'),
            presenceRaw(row, 'merchant_id'),
            typeof row.destination_hash === 'string'
              ? row.destination_hash
              : null,
            presenceKind(row, 'destination_hash'),
            presenceRaw(row, 'destination_hash'),
            typeof row.destination_url === 'string'
              ? row.destination_url
              : null,
            presenceKind(row, 'destination_url'),
            presenceRaw(row, 'destination_url'),
            typeof row.status === 'string' ? row.status : null,
            typeof row.owner_token === 'string' ? row.owner_token : null,
            typeof row.attempt_token === 'string' ? row.attempt_token : null,
            asIso(row.lease_expires_at),
            presenceKind(row, 'lease_expires_at'),
            presenceRaw(row, 'lease_expires_at'),
            asIso(row.created_at),
            asIso(row.updated_at),
            asIso(row.ops_alerted_at),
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
             id, conversion_id, offer_id, offer_name, merchant_id,
             source, aff_sub1, user_id, attribution_source,
             conversion_status, datetime_conversion,
             currency, sale_amount, payout
           ) VALUES (
             $1, $2::bigint, $3::bigint, $4, $5::bigint,
             $6, $7, $8, $9,
             $10, $11::timestamptz,
             $12, $13::numeric, $14::numeric
           )`,
          [
            row._id
              ? String(row._id).toLowerCase()
              : new Types.ObjectId().toHexString(),
            conversionId,
            Number(row.offer_id),
            String(row.offer_name),
            typeof row.merchant_id === 'number' ? row.merchant_id : 1,
            typeof row.source === 'string' ? row.source : null,
            typeof row.aff_sub1 === 'string' ? row.aff_sub1 : null,
            row.user_id ? String(row.user_id).toLowerCase() : null,
            typeof row.attribution_source === 'string'
              ? row.attribution_source
              : null,
            typeof row.conversion_status === 'string'
              ? row.conversion_status
              : 'pending',
            asIso(row.datetime_conversion),
            typeof row.currency === 'string' ? row.currency : 'THB',
            typeof row.sale_amount === 'number' ? row.sale_amount : 0,
            typeof row.payout === 'number' ? row.payout : 0,
          ],
        );
      }
    },
    storedOffers: async () => {
      const res = await pool.query<{
        id: string;
        offer_id: string | number | null;
        merchant_id: string | number | null;
        offer_name: string | null;
        offer_name_display: string | null;
        source: string | null;
        status: string | null;
        ops_alerted_at: string | null;
        brand_id: string | null;
        created_at: string | null;
        updated_at: string | null;
      }>(
        `SELECT id, offer_id, merchant_id, offer_name, offer_name_display,
                source, status,
                to_char(ops_alerted_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS ops_alerted_at,
                brand_id,
                to_char(created_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS created_at,
                to_char(updated_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS updated_at
         FROM "${schema}".${OFFERS_TABLE}
         ORDER BY id`,
      );
      return res.rows.map((row) => {
        const out: Record<string, unknown> = { _id: row.id };
        if (row.offer_id !== null) out.offer_id = Number(row.offer_id);
        if (row.merchant_id !== null) out.merchant_id = Number(row.merchant_id);
        if (row.offer_name !== null) out.offer_name = row.offer_name;
        if (row.offer_name_display !== null) {
          out.offer_name_display = row.offer_name_display;
        }
        if (row.source !== null) out.source = row.source;
        if (row.status !== null) out.status = row.status;
        if (row.ops_alerted_at !== null) {
          out.ops_alerted_at = new Date(row.ops_alerted_at);
        }
        if (row.brand_id !== null) out.brand_id = row.brand_id;
        if (row.created_at !== null) out.createdAt = new Date(row.created_at);
        if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);
        return out;
      });
    },
    storedReservations: async () => {
      const res = await pool.query<{
        id: string;
        source: string | null;
        user_id: string | null;
        offer_id: string | number | null;
        merchant_id: string | number | null;
        destination_hash: string | null;
        destination_url: string | null;
        status: string | null;
        owner_token: string | null;
        attempt_token: string | null;
        lease_expires_at: string | null;
        created_at: string | null;
        updated_at: string | null;
        ops_alerted_at: string | null;
      }>(
        `SELECT id, source, user_id, offer_id, merchant_id,
                destination_hash, destination_url, status, owner_token, attempt_token,
                to_char(lease_expires_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS lease_expires_at,
                to_char(created_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS created_at,
                to_char(updated_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS updated_at,
                to_char(ops_alerted_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS ops_alerted_at
         FROM "${schema}".${RESERVATIONS_TABLE}
         ORDER BY id`,
      );
      return res.rows.map((row) => {
        const out: Record<string, unknown> = { _id: row.id };
        if (row.source !== null) out.source = row.source;
        if (row.user_id !== null) out.user_id = row.user_id;
        if (row.offer_id !== null) out.offer_id = Number(row.offer_id);
        if (row.merchant_id !== null) out.merchant_id = Number(row.merchant_id);
        if (row.destination_hash !== null) {
          out.destination_hash = row.destination_hash;
        }
        if (row.destination_url !== null) {
          out.destination_url = row.destination_url;
        }
        if (row.status !== null) out.status = row.status;
        if (row.owner_token !== null) out.owner_token = row.owner_token;
        if (row.attempt_token !== null) out.attempt_token = row.attempt_token;
        if (row.lease_expires_at !== null) {
          out.lease_expires_at = new Date(row.lease_expires_at);
        }
        if (row.created_at !== null) out.created_at = new Date(row.created_at);
        if (row.updated_at !== null) out.updated_at = new Date(row.updated_at);
        if (row.ops_alerted_at !== null) {
          out.ops_alerted_at = new Date(row.ops_alerted_at);
        }
        return out;
      });
    },
    brokenPort: () => new PostgresAlertSweepsAdapter(pool, brokenSchema),
  };
}

describePostgres('PostgresAlertSweepsAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('sweeps');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${OFFERS_TABLE} AS
       SELECT (1 / 0)::text AS id,
              0::bigint AS offer_id,
              ''::text AS offer_name,
              ''::text AS offer_name_display,
              ''::text AS source,
              ''::text AS status,
              now() AS ops_alerted_at,
              ''::text AS brand_id,
              now() AS created_at
       WHERE (1 / 0) = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${RESERVATIONS_TABLE} AS
       SELECT (1 / 0)::text AS id,
              0::numeric AS offer_id,
              ''::text AS user_id,
              ''::text AS status,
              now() AS lease_expires_at,
              now() AS ops_alerted_at
       WHERE (1 / 0) = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${CONVERSIONS_TABLE} AS
       SELECT (1 / 0)::text AS id,
              ''::text AS source,
              0::bigint AS offer_id,
              ''::text AS offer_name,
              ''::text AS aff_sub1,
              ''::text AS user_id,
              ''::text AS attribution_source,
              now() AS datetime_conversion
       WHERE (1 / 0) = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeAlertSweepsPortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as PgPoolConnection;
    expect(() => new PostgresAlertSweepsAdapter(client, 'a"; DROP')).toThrow(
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

    describeAlertSweepsPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema),
    );
  });
});
