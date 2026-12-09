import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeOfferCouponWritePortContract,
  type OfferCouponWriteContractHarness,
} from './offer-coupon-write.port.contract';
import { PostgresOfferCouponWriteAdapter } from './offer-coupon-write.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[offer-coupon-write postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/;
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

const COUPON_COLS = [
  'name',
  'code',
  'code_enabled',
  'start_date',
  'end_date',
  'discount',
  'quantity',
  'quantity_used',
  'disabled',
] as const;

function asIsoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
  txMode: 'direct' | 'adapter' = 'direct',
): OfferCouponWriteContractHarness {
  return {
    port: () => new PostgresOfferCouponWriteAdapter(pool, schema),
    transactions: () =>
      txMode === 'direct'
        ? new DirectPgTransactionAdapter(pool)
        : new PostgresTransactionAdapter(pool),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".coupons, "${schema}".offers`);
    },
    insertCoupons: async (rows) => {
      for (const row of rows) {
        const hasOffer = Object.prototype.hasOwnProperty.call(row, 'offer_id');
        const rawOffer = row.offer_id;
        const hexOffer =
          typeof rawOffer === 'string' && OBJECT_ID_HEX.test(rawOffer)
            ? rawOffer
            : null;
        const offerKind = !hasOffer
          ? null
          : hexOffer !== null
            ? 'objectid'
            : rawOffer === null
              ? 'null'
              : typeof rawOffer === 'string'
                ? 'string'
                : 'json';
        const offerRaw =
          hasOffer && hexOffer === null && rawOffer !== null
            ? JSON.stringify(rawOffer)
            : null;

        const hasArchived = Object.prototype.hasOwnProperty.call(
          row,
          'archived_at',
        );
        const archivedAt = asIsoOrNull(row.archived_at);

        const extra: Record<string, unknown> = {};
        if (row.legacy_note !== undefined) extra.legacy_note = row.legacy_note;

        await pool.query(
          `INSERT INTO "${schema}".coupons (
             id, name, code, code_enabled, offer_id, offer_id_present,
             offer_id_kind, offer_id_raw, start_date, end_date, discount,
             quantity, quantity_used, disabled, archived_at,
             archived_at_present, archived_by_admin_id, extra, version,
             created_at, updated_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, $8::jsonb, $9, $10, $11::numeric,
             $12::numeric, $13::integer, $14, $15::timestamptz,
             $16, $17, $18::jsonb, $19::integer,
             $20::timestamptz, $21::timestamptz
           )`,
          [
            String(row._id),
            (row.name as string) ?? null,
            (row.code as string) ?? null,
            typeof row.code_enabled === 'boolean' ? row.code_enabled : null,
            hexOffer,
            hasOffer,
            offerKind,
            offerRaw,
            (row.start_date as string) ?? null,
            (row.end_date as string) ?? null,
            row.discount !== undefined ? String(row.discount) : null,
            row.quantity !== undefined ? String(row.quantity) : null,
            row.quantity_used !== undefined ? Number(row.quantity_used) : null,
            typeof row.disabled === 'boolean' ? row.disabled : null,
            archivedAt,
            hasArchived,
            (row.archived_by_admin_id as string) ?? null,
            Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
            typeof row.__v === 'number' ? row.__v : null,
            asIsoOrNull(row.createdAt),
            asIsoOrNull(row.updatedAt),
          ],
        );
      }
    },
    insertOffers: async (rows) => {
      let seq = 1;
      for (const row of rows) {
        const seedIdx = seq++;
        await pool.query(
          `INSERT INTO "${schema}".offers (
             id, source, offer_id, offer_name, commissions, countries_iso, countries
           ) VALUES ($1, $2, $3::bigint, $4, $5::jsonb, $6::jsonb, $7)`,
          [
            String(row._id),
            typeof row.source === 'string' ? row.source : `seed-${seedIdx}`,
            typeof row.offer_id === 'number'
              ? String(row.offer_id)
              : String(seedIdx),
            (row.offer_name as string) ?? null,
            row.commissions !== undefined
              ? JSON.stringify(row.commissions)
              : null,
            row.countries_iso !== undefined
              ? JSON.stringify(row.countries_iso)
              : null,
            (row.countries as string) ?? null,
          ],
        );
      }
    },
    storedCoupon: async (id) => {
      const result = await pool.query<Record<string, unknown>>(
        `SELECT id, offer_id, offer_id_present, offer_id_kind, offer_id_raw,
                ${COUPON_COLS.join(', ')},
                to_char(archived_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS archived_at,
                archived_at_present, archived_by_admin_id, extra, version,
                to_char(created_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS created_at,
                to_char(updated_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS updated_at
         FROM "${schema}".coupons
         WHERE id = $1
         LIMIT 1`,
        [id],
      );
      const r = result.rows[0];
      if (!r) return null;
      const out: Record<string, unknown> = { _id: r.id };
      if (r.offer_id_present) {
        if (r.offer_id_kind === 'null') out.offer_id = null;
        else if (r.offer_id !== null) out.offer_id = r.offer_id;
        else if (r.offer_id_raw !== null) out.offer_id = r.offer_id_raw;
        else out.offer_id = null;
      }
      for (const col of COUPON_COLS) {
        const val = r[col];
        if (val === null || val === undefined) continue;
        out[col] =
          col === 'discount' || col === 'quantity' || col === 'quantity_used'
            ? Number(val)
            : val;
      }
      if (r.archived_at !== null)
        out.archived_at = new Date(String(r.archived_at));
      else if (r.archived_at_present) out.archived_at = null;
      if (r.archived_by_admin_id !== null) {
        out.archived_by_admin_id = r.archived_by_admin_id;
      }
      if (r.extra && typeof r.extra === 'object' && !Array.isArray(r.extra)) {
        Object.assign(out, r.extra as Record<string, unknown>);
      }
      if (r.created_at !== null) out.createdAt = new Date(String(r.created_at));
      if (r.updated_at !== null) out.updatedAt = new Date(String(r.updated_at));
      if (r.version !== null) out.__v = Number(r.version);
      return out;
    },
    storedCouponIds: async () => {
      const result = await pool.query<{ id: string }>(
        `SELECT id FROM "${schema}".coupons ORDER BY id COLLATE "C" ASC`,
      );
      return result.rows.map((r) => r.id);
    },
    idOf: (hex) => hex,
    idAt: (n) => `646315c0ffee000000${String(n).padStart(6, '0')}`,
    brokenPort: () =>
      new PostgresOfferCouponWriteAdapter(
        pool as unknown as PgConnection,
        brokenSchema,
      ),
    isStoreDownError: (error) =>
      error instanceof Error &&
      (sqlStateOf(error) === '22012' ||
        sqlStateOf(error) === '55000' ||
        sqlStateOf(error) === '42P01'),
  };
}

describePostgres('PostgresOfferCouponWriteAdapter on PostgreSQL', () => {
  jest.setTimeout(60_000);
  let server: TestPostgres;
  let pool: Pool;
  const schema = `coupon_write_${process.pid}_${Date.now()}`;
  const brokenSchema = `${schema}_broken`;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool();
    await pool.query(`CREATE SCHEMA "${schema}"`);
    await applyAllMigrations(pool, schema);
    await pool.query(`CREATE SCHEMA "${brokenSchema}"`);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".coupons AS
       SELECT * FROM "${schema}".coupons WHERE (1 / 0) = 0 LIMIT 9223372036854775807`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".offers AS
       SELECT * FROM "${schema}".offers WHERE (1 / 0) = 0 LIMIT 9223372036854775807`,
    );
  });

  afterAll(async () => {
    await pool
      ?.query(`DROP SCHEMA IF EXISTS "${brokenSchema}" CASCADE`)
      .catch(() => undefined);
    await pool
      ?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
      .catch(() => undefined);
    await server?.stop();
  });

  describeOfferCouponWritePortContract('PostgreSQL (DirectPg)', () =>
    harness(pool, schema, brokenSchema, 'direct'),
  );

  describeOfferCouponWritePortContract(
    'PostgreSQL (PostgresTransactionAdapter)',
    () => harness(pool, schema, brokenSchema, 'adapter'),
  );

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

    describeOfferCouponWritePortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema, 'direct'),
    );
  });
});
