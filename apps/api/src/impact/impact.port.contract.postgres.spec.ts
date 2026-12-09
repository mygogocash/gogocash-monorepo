import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import { describeImpactPortContract } from './impact.port.contract';
import { PostgresImpactAdapter } from './impact.postgres.adapter';

/**
 * `ImpactPort` on PostgreSQL 19 (`0033_offers.sql`, `0027_deeplinks.sql`,
 * `0034_fee_rates.sql`, `0043`), running the shared contract plus
 * `America/New_York` TimeZone UTC verification and broken-view checks.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[impact postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

function toDate(value: unknown): Date | undefined {
  if (value === null || value === undefined) return undefined;
  if (value instanceof Date) return value;
  return new Date(String(value));
}

function toNumberOrRaw(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'number') return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : value;
}

describePostgres('PostgresImpactAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;
  let adapter: PostgresImpactAdapter;
  let brokenAdapter: PostgresImpactAdapter;
  let absentFeeAdapter: PostgresImpactAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(10);
    schema = await server.createSchema('impactport');
    brokenSchema = await server.createSchema('impactportbroken');
    await applyAllMigrations(pool, schema);
    await pool.query(`
      CREATE VIEW "${brokenSchema}".offers AS
      SELECT (1 / 0)::text AS id,
             (1 / 0)::bigint AS offer_id,
             ''::text AS brand_id,
             ''::text AS source,
             ''::text AS sync_mode,
             ''::text AS fee_mode,
             0::numeric AS commission_store,
             '[]'::jsonb AS commissions,
             '[]'::jsonb AS product_type,
             0::numeric AS upsize_special_commission,
             '[]'::jsonb AS upsize_product_types,
             '[]'::jsonb AS countries_iso,
             ''::text AS countries,
             ''::text AS tracking_link,
             false AS allows_deep_linking,
             now() AS partner_last_synced_at,
             ''::text AS partner_last_sync_state,
             ''::text AS partner_last_sync_error,
             0::bigint AS seq
      WHERE (1 / 0) = 0;

      CREATE VIEW "${brokenSchema}".deeplinks AS
      SELECT (1 / 0)::text AS id,
             ''::text AS source,
             ''::text AS source_kind,
             ''::text AS user_id,
             ''::text AS user_id_kind,
             0::bigint AS offer_id,
             ''::text AS offer_id_kind,
             0::bigint AS merchant_id,
             ''::text AS destination_hash,
             ''::text AS destination_hash_kind,
             ''::text AS deeplink,
             ''::text AS destination_url,
             ''::text AS destination_url_kind,
             ARRAY[]::timestamptz[] AS click_date,
             ''::text AS click_date_kind,
             ''::text AS click_date_scalar,
             now() AS created_at,
             now() AS updated_at
      WHERE (1 / 0) = 0;

      CREATE VIEW "${brokenSchema}".fee_rates AS
      SELECT 1::bigint AS row_id,
             (1 / 0)::numeric AS system,
             ''::text AS system_kind,
             ''::text AS system_raw
      WHERE (1 / 0) = 0;
    `);
    adapter = new PostgresImpactAdapter(pool, { schema });
    brokenAdapter = new PostgresImpactAdapter(pool, { schema: brokenSchema });
    absentFeeAdapter = new PostgresImpactAdapter(pool, {
      feeRatePool: null,
      schema,
    });
  });

  afterAll(async () => {
    await server?.stop();
  });

  const reset = async (): Promise<void> => {
    await pool.query(
      `TRUNCATE "${schema}".offers, "${schema}".deeplinks, "${schema}".fee_rates RESTART IDENTITY`,
    );
  };

  const seedOffer = async (doc: Record<string, unknown>): Promise<void> => {
    const id =
      typeof doc._id === 'string'
        ? doc._id.toLowerCase()
        : doc._id instanceof Types.ObjectId
          ? doc._id.toHexString()
          : new Types.ObjectId().toHexString();
    await pool.query(
      `INSERT INTO "${schema}".offers (
         id,
         source,
         offer_id,
         offer_name,
         brand_id,
         sync_mode,
         fee_mode,
         commission_store,
         commissions,
         tracking_link,
         allows_deep_linking,
         partner_last_synced_at,
         partner_last_sync_state,
         partner_last_sync_error,
         updated_at
       ) VALUES (
         $1, $2, $3::bigint, $4, $5, $6, $7, $8::numeric, $9::jsonb,
         $10, $11::boolean, $12::timestamptz, $13, $14, $15::timestamptz
       )`,
      [
        id,
        doc.source ?? null,
        doc.offer_id ?? null,
        doc.offer_name ?? null,
        doc.brand_id === undefined || doc.brand_id === null
          ? null
          : String(doc.brand_id),
        doc.sync_mode ?? null,
        doc.fee_mode ?? null,
        doc.commission_store ?? null,
        doc.commissions === undefined ? null : JSON.stringify(doc.commissions),
        doc.tracking_link ?? null,
        doc.allows_deep_linking ?? null,
        doc.partner_last_synced_at instanceof Date
          ? doc.partner_last_synced_at.toISOString()
          : (doc.partner_last_synced_at ?? null),
        doc.partner_last_sync_state ?? null,
        doc.partner_last_sync_error ?? null,
        doc.updatedAt instanceof Date
          ? doc.updatedAt.toISOString()
          : (doc.updatedAt ?? null),
      ],
    );
  };

  const seedLink = async (doc: Record<string, unknown>): Promise<void> => {
    const id =
      typeof doc._id === 'string'
        ? doc._id.toLowerCase()
        : doc._id instanceof Types.ObjectId
          ? doc._id.toHexString()
          : new Types.ObjectId().toHexString();
    const clickDates = Array.isArray(doc.click_date)
      ? (doc.click_date as Date[]).map((d) => d.toISOString())
      : null;
    await pool.query(
      `INSERT INTO "${schema}".deeplinks (
         id,
         source,
         source_kind,
         user_id,
         user_id_kind,
         offer_id,
         offer_id_kind,
         merchant_id,
         destination_hash,
         destination_hash_kind,
         deeplink,
         destination_url,
         destination_url_kind,
         click_date,
         click_date_kind
       ) VALUES (
         $1, $2, $3, $4, $5, $6::bigint, $7, $8::bigint,
         $9, $10, $11, $12, $13, $14::timestamptz[], $15
       )`,
      [
        id,
        doc.source ?? null,
        doc.source === undefined
          ? null
          : doc.source === null
            ? 'null'
            : 'string',
        doc.user_id ?? null,
        doc.user_id === undefined ? null : 'objectid',
        doc.offer_id ?? null,
        doc.offer_id === undefined ? null : 'number',
        doc.merchant_id ?? null,
        doc.destination_hash ?? null,
        doc.destination_hash === undefined ? null : 'string',
        doc.deeplink ?? null,
        doc.destination_url ?? null,
        doc.destination_url === undefined ? null : 'string',
        clickDates,
        clickDates ? 'array' : null,
      ],
    );
  };

  const seedFee = async (doc: Record<string, unknown>): Promise<void> => {
    const id = new Types.ObjectId().toHexString();
    await pool.query(
      `INSERT INTO "${schema}".fee_rates (
         id,
         system,
         system_stored,
         system_kind
       ) VALUES ($1, $2::numeric, $3, $4)`,
      [
        id,
        doc.system ?? null,
        doc.system === undefined ? null : true,
        doc.system === undefined
          ? null
          : doc.system === null
            ? 'null'
            : 'number',
      ],
    );
  };

  const readOffers = async (): Promise<Record<string, unknown>[]> => {
    const { rows } = await pool.query<{
      id: string;
      source: string | null;
      offer_id: string | null;
      offer_name: string | null;
      brand_id: string | null;
      sync_mode: string | null;
      fee_mode: string | null;
      commission_store: string | null;
      commissions: unknown;
      tracking_link: string | null;
      allows_deep_linking: boolean | null;
      partner_last_synced_at_utc: string | null;
      partner_last_sync_state: string | null;
      partner_last_sync_error: string | null;
      updated_at_utc: string | null;
    }>(
      `SELECT
         id,
         source,
         offer_id,
         offer_name,
         brand_id,
         sync_mode,
         fee_mode,
         commission_store,
         commissions,
         tracking_link,
         allows_deep_linking,
         to_char(partner_last_synced_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS partner_last_synced_at_utc,
         partner_last_sync_state,
         partner_last_sync_error,
         to_char(updated_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS updated_at_utc
       FROM "${schema}".offers
       ORDER BY seq ASC NULLS LAST, id ASC`,
    );
    return rows.map((row) => {
      const out: Record<string, unknown> = { _id: row.id };
      if (row.source !== null) out.source = row.source;
      if (row.offer_id !== null) out.offer_id = Number(row.offer_id);
      if (row.offer_name !== null) out.offer_name = row.offer_name;
      if (row.brand_id !== null) out.brand_id = row.brand_id;
      if (row.sync_mode !== null) out.sync_mode = row.sync_mode;
      if (row.fee_mode !== null) out.fee_mode = row.fee_mode;
      if (row.commission_store !== null) {
        out.commission_store = toNumberOrRaw(row.commission_store);
      }
      if (row.commissions !== null) out.commissions = row.commissions;
      if (row.tracking_link !== null) out.tracking_link = row.tracking_link;
      if (row.allows_deep_linking !== null) {
        out.allows_deep_linking = row.allows_deep_linking;
      }
      if (row.partner_last_synced_at_utc !== null) {
        out.partner_last_synced_at = toDate(row.partner_last_synced_at_utc);
      }
      if (row.partner_last_sync_state !== null) {
        out.partner_last_sync_state = row.partner_last_sync_state;
      }
      if (
        row.partner_last_sync_state !== null ||
        row.partner_last_sync_error !== null
      ) {
        out.partner_last_sync_error = row.partner_last_sync_error;
      }
      if (row.updated_at_utc !== null) {
        out.updatedAt = toDate(row.updated_at_utc);
      }
      return out;
    });
  };

  const readLinks = async (): Promise<Record<string, unknown>[]> => {
    const { rows } = await pool.query<{
      id: string;
      source: string | null;
      user_id: string | null;
      offer_id: string | null;
      merchant_id: string | null;
      destination_hash: string | null;
      deeplink: string | null;
      destination_url: string | null;
      click_dates_utc: string[] | null;
    }>(
      `SELECT
         id,
         source,
         user_id,
         offer_id,
         merchant_id,
         destination_hash,
         deeplink,
         destination_url,
         ARRAY(
           SELECT to_char(t AT TIME ZONE 'UTC', '${UTC_FORMAT}')
           FROM unnest(COALESCE(click_date, '{}'::timestamptz[])) AS t
         ) AS click_dates_utc
       FROM "${schema}".deeplinks
       ORDER BY seq ASC NULLS LAST, id ASC`,
    );
    return rows.map((row) => {
      const out: Record<string, unknown> = { _id: row.id };
      if (row.source !== null) out.source = row.source;
      if (row.user_id !== null) out.user_id = row.user_id;
      if (row.offer_id !== null) out.offer_id = Number(row.offer_id);
      if (row.merchant_id !== null) out.merchant_id = Number(row.merchant_id);
      if (row.destination_hash !== null) {
        out.destination_hash = row.destination_hash;
      }
      if (row.deeplink !== null) out.deeplink = row.deeplink;
      if (row.destination_url !== null) {
        out.destination_url = row.destination_url;
      }
      if (row.click_dates_utc) {
        out.click_date = row.click_dates_utc.map((iso) => new Date(iso));
      }
      return out;
    });
  };

  describeImpactPortContract('postgres', () => ({
    port: () => adapter,
    reset,
    seedOffer,
    seedOffers: async (docs) => {
      for (const doc of docs) await seedOffer(doc);
    },
    seedLink,
    offers: readOffers,
    links: readLinks,
    seedFee,
    broken: () => brokenAdapter,
    absentFeePort: () => absentFeeAdapter,
    supportsNonHexBrandId: false,
  }));

  describeZones(`TimeZone ${ZONE} parity`, () => {
    it('keeps synced_at, untouched updatedAt, and click_date tap timestamps identical under America/New_York', async () => {
      await reset();
      const oldAt = new Date('2026-10-01T00:00:00.000Z');
      const syncedAt = new Date('2026-11-17T05:00:00.000Z');
      const tapAt = new Date('2026-11-17T06:00:00.000Z');
      await seedOffer({
        _id: 'aaaaaaaaaaaaaaaaaaaaaaa1',
        source: 'impact',
        offer_id: 50251,
        sync_mode: 'managed',
        commissions: [{ Commission: '5%' }],
        updatedAt: oldAt,
      });

      await withSessionTimeZone(ZONE, async () => {
        const res = await adapter.refreshProgramme(50251, {
          commissions: [{ Commission: '40%' }],
          partner_last_synced_at: syncedAt,
          partner_last_sync_state: 'succeeded',
          partner_last_sync_error: null,
        });
        expect(res).toBe('written');

        await adapter.recordMintReceipt(
          {
            userId: 'bbbbbbbbbbbbbbbbbbbbbbb1',
            offerId: 50251,
            merchantId: 778,
            destinationHash: 'a'.repeat(64),
            deeplink: 'https://impact.example/tz',
            destinationUrl: 'https://shop.example/tz',
          },
          tapAt,
        );
      });

      const [offer] = await readOffers();
      expect(offer.partner_last_synced_at).toEqual(syncedAt);
      expect(offer.updatedAt).toEqual(oldAt);
      const [link] = await readLinks();
      expect(link.click_date).toEqual([tapAt]);
    });
  });
});
