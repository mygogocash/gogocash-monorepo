import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeOfferCashbackAllowedPortContract,
  type OfferCashbackAllowedContractHarness,
} from 'src/offer/offer-cashback-allowed.port.contract';
import {
  describeCachedDestinationContract,
  describeClickPreflightContract,
  describeInvolveReadPortContract,
  describeMemberConversionContract,
  type CachedDestinationContractHarness,
  type ClickPreflightContractHarness,
  type MemberConversionContractHarness,
  type SeedRow,
} from './involve-read.port.contract';
import { PostgresInvolveReadAdapter } from './involve-read.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[involve-read postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".offers AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::bigint AS offer_id,
           (1 / 0)::bigint AS merchant_id,
           (1 / 0)::text AS offer_name,
           (1 / 0)::text AS offer_name_display,
           (1 / 0)::text AS categories,
           (1 / 0)::text AS preview_url,
           (1 / 0)::text AS tracking_link,
           ARRAY[]::text[] AS merchant_domains,
           (1 / 0)::bigint AS provider_offer_id,
           (1 / 0)::text AS provider_offer_id_kind,
           'null'::jsonb AS provider_offer_id_raw,
           (1 / 0)::bigint AS provider_merchant_id,
           (1 / 0)::text AS tracking_period_mode,
           0::numeric AS tracking_days,
           0::numeric AS confirm_days,
           0::numeric AS validation_terms,
           (1 / 0)::text AS flow_type,
           0::numeric AS max_cap,
           (1 / 0)::text AS currency,
           (1 / 0)::text AS source,
           (1 / 0)::text AS source_kind,
           false AS disabled,
           (1 / 0)::text AS status,
           (1 / 0)::text AS partner_availability,
           false AS cashback_allowed,
           (1 / 0)::text AS partner_hidden_reason,
           0::integer AS consecutive_mint_failures,
           now() AS mint_circuit_last_failure_at,
           now() AS updated_at,
           0::numeric AS upsize_max_cap,
           (1 / 0)::text AS upsize_start_date,
           (1 / 0)::text AS upsize_end_date,
           (1 / 0)::text AS upsize_start_time,
           (1 / 0)::text AS upsize_end_time,
           ARRAY[]::text[] AS stored_null_keys
    FROM (VALUES (1)) AS v(n) WHERE v.n / (v.n - 1) = 1;

    CREATE VIEW "${brokenSchema}".fee_rates AS
    SELECT 0::numeric AS system,
           0::numeric AS max_cap
    FROM (VALUES (1)) AS v(n) WHERE v.n / (v.n - 1) = 1;

    CREATE VIEW "${brokenSchema}".involve_shops AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS source,
           (1 / 0)::text AS shop_id,
           (1 / 0)::text AS shop_id_kind,
           (1 / 0)::text AS offer_id,
           false AS active,
           now() AS period_end,
           (1 / 0)::text AS tracking_link,
           (1 / 0)::text AS shop_name
    FROM (VALUES (1)) AS v(n) WHERE v.n / (v.n - 1) = 1;

    CREATE VIEW "${brokenSchema}".deeplinks AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::bigint AS offer_id,
           (1 / 0)::text AS offer_id_text,
           (1 / 0)::text AS offer_id_kind,
           (1 / 0)::bigint AS merchant_id,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS user_id_kind,
           (1 / 0)::text AS deeplink,
           ARRAY[]::timestamptz[] AS click_date,
           (1 / 0)::text AS click_date_kind,
           (1 / 0)::text AS click_date_scalar,
           (1 / 0)::text AS source,
           (1 / 0)::text AS source_kind,
           0::double precision AS source_number,
           (1 / 0)::text AS destination_url,
           (1 / 0)::text AS destination_url_kind,
           (1 / 0)::text AS destination_hash,
           (1 / 0)::text AS destination_hash_kind,
           0::double precision AS destination_hash_number,
           now() AS created_at,
           now() AS updated_at,
           'null'::jsonb AS share,
           'null'::jsonb AS extra,
           0::integer AS version
    FROM (VALUES (1)) AS v(n) WHERE v.n / (v.n - 1) = 1;

    CREATE VIEW "${brokenSchema}".conversions AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::bigint AS conversion_id,
           (1 / 0)::text AS adv_sub1,
           (1 / 0)::text AS adv_sub2,
           (1 / 0)::text AS adv_sub3,
           (1 / 0)::text AS adv_sub4,
           (1 / 0)::text AS adv_sub5,
           (1 / 0)::text AS aff_sub1,
           (1 / 0)::text AS aff_sub2,
           (1 / 0)::text AS aff_sub3,
           (1 / 0)::text AS aff_sub4,
           (1 / 0)::text AS aff_sub5,
           (1 / 0)::text AS affiliate_remarks,
           (1 / 0)::text AS rejection_reason_type,
           0::numeric AS base_payout,
           0::numeric AS bonus_payout,
           (1 / 0)::text AS conversion_status,
           (1 / 0)::text AS currency,
           now() AS datetime_conversion,
           (1 / 0)::bigint AS merchant_id,
           (1 / 0)::bigint AS offer_id,
           (1 / 0)::text AS offer_name,
           0::numeric AS payout,
           0::numeric AS sale_amount,
           false AS add_point,
           (1 / 0)::text AS source,
           (1 / 0)::bigint AS catalog_offer_id,
           (1 / 0)::text AS catalog_offer_source,
           0::numeric AS catalog_max_cap,
           (1 / 0)::text AS catalog_currency,
           0::integer AS catalog_policy_version,
           (1 / 0)::text AS attribution_source,
           (1 / 0)::text AS original_currency,
           false AS quest_synthetic_reward,
           0::numeric AS terms_fee_percent,
           0::numeric AS terms_max_cap,
           0::numeric AS locked_cashback,
           false AS upsize_window_matched,
           0::numeric AS upsize_max_cap_snapshot,
           now() AS created_at,
           (1 / 0)::text AS flag_reason,
           'null'::jsonb AS hold_release,
           false AS flagged,
           now() AS partner_reversal_open_at,
           'null'::jsonb AS raw,
           (1 / 0)::text AS partner_status,
           now() AS partner_paid_at,
           now() AS partner_approved_at,
           'null'::jsonb AS extra,
           ARRAY[]::text[] AS stored_absent_keys,
           ARRAY[]::text[] AS stored_null_keys,
           (1 / 0)::text AS user_id
    FROM (VALUES (1)) AS v(n) WHERE v.n / (v.n - 1) = 1;
  `);
}

async function seedOfferRows(
  pool: Pool,
  schema: string,
  rows: readonly SeedRow[],
): Promise<void> {
  const table = `"${schema}".offers`;
  for (const row of rows) {
    const nullKeys: string[] = [];
    for (const [k, v] of Object.entries(row)) {
      if (v === null) nullKeys.push(k);
    }
    const providerOfferRaw = row.provider_offer_id;
    const isProviderOfferStr = typeof providerOfferRaw === 'string';
    await pool.query(
      `INSERT INTO ${table} (
        id, source, source_kind, offer_id, merchant_id, offer_name, offer_name_display,
        categories, preview_url, tracking_link, merchant_domains,
        provider_offer_id, provider_offer_id_kind, provider_offer_id_raw,
        provider_merchant_id, tracking_period_mode, tracking_days, confirm_days,
        validation_terms, flow_type, max_cap, currency, disabled, status,
        partner_availability, cashback_allowed, partner_hidden_reason,
        consecutive_mint_failures, mint_circuit_last_failure_at,
        updated_at, stored_null_keys
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, $10, $11::text[],
        $12, $13, $14::jsonb,
        $15, $16, $17, $18,
        $19, $20, $21, $22, $23, $24,
        $25, $26, $27,
        $28, $29::timestamptz,
        $30::timestamptz, $31::text[]
      )`,
      [
        row.id,
        row.source ?? null,
        'source' in row ? (row.source === null ? 'null' : 'string') : null,
        row.offer_id ?? null,
        row.merchant_id ?? null,
        row.offer_name ?? null,
        row.offer_name_display ?? null,
        row.categories === undefined ? null : String(row.categories),
        row.preview_url ?? null,
        row.tracking_link ?? null,
        Array.isArray(row.merchant_domains) ? row.merchant_domains : null,
        isProviderOfferStr ? null : (providerOfferRaw ?? null),
        'provider_offer_id' in row && providerOfferRaw !== null
          ? isProviderOfferStr
            ? 'string'
            : 'number'
          : null,
        isProviderOfferStr ? JSON.stringify(providerOfferRaw) : null,
        row.provider_merchant_id ?? null,
        row.tracking_period_mode ?? null,
        row.tracking_days ?? null,
        row.confirm_days ?? null,
        row.validation_terms ?? null,
        row.flow_type ?? null,
        row.max_cap ?? null,
        row.currency ?? null,
        row.disabled ?? null,
        row.status ?? null,
        row.partner_availability ?? null,
        row.cashback_allowed ?? null,
        row.partner_hidden_reason ?? null,
        row.consecutive_mint_failures ?? null,
        row.mint_circuit_last_failure_at instanceof Date
          ? row.mint_circuit_last_failure_at.toISOString()
          : null,
        row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
        nullKeys.length > 0 ? nullKeys : null,
      ],
    );
  }
}

async function seedFeeRateRows(
  pool: Pool,
  schema: string,
  rows: readonly SeedRow[],
): Promise<void> {
  const table = `"${schema}".fee_rates`;
  for (const row of rows) {
    await pool.query(
      `INSERT INTO ${table} (id, system, system_stored, system_kind, max_cap, max_cap_stored, max_cap_kind)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        row.id,
        row.system ?? null,
        'system' in row ? true : null,
        'system' in row ? (row.system === null ? 'null' : 'number') : null,
        row.max_cap ?? null,
        'max_cap' in row ? true : null,
        'max_cap' in row ? (row.max_cap === null ? 'null' : 'number') : null,
      ],
    );
  }
}

async function seedInvolveShopRows(
  pool: Pool,
  schema: string,
  rows: readonly SeedRow[],
): Promise<void> {
  const table = `"${schema}".involve_shops`;
  for (const row of rows) {
    const shopIdVal = row.shopId;
    await pool.query(
      `INSERT INTO ${table} (
        id, source, shop_id, shop_id_kind, offer_id, offer_id_kind,
        shop_name, shop_link, country, cashback_rate, cashback_rate_kind,
        tracking_link, period_end, period_end_kind, active, active_kind
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        $7, $8, $9, $10, $11,
        $12, $13::timestamptz, $14, $15, $16
      )`,
      [
        row.id,
        row.source ?? null,
        shopIdVal === undefined || shopIdVal === null
          ? null
          : String(shopIdVal),
        typeof shopIdVal === 'number'
          ? 'number'
          : typeof shopIdVal === 'string'
            ? 'string'
            : null,
        row.offerId ?? null,
        'offerId' in row && row.offerId !== null ? 'objectid' : null,
        row.shopName ?? null,
        row.shopLink ?? null,
        row.country ?? null,
        row.cashbackRate === undefined ? null : String(row.cashbackRate),
        typeof row.cashbackRate === 'number' ? 'number' : null,
        row.trackingLink ?? null,
        row.periodEnd instanceof Date ? row.periodEnd.toISOString() : null,
        row.periodEnd instanceof Date
          ? 'instant'
          : row.periodEnd === null
            ? 'null'
            : null,
        typeof row.active === 'boolean' ? row.active : null,
        typeof row.active === 'boolean' ? 'bool' : null,
      ],
    );
  }
}

async function seedDeeplinkRows(
  pool: Pool,
  schema: string,
  rows: readonly SeedRow[],
): Promise<void> {
  const table = `"${schema}".deeplinks`;
  const KNOWN = new Set([
    'id',
    'offer_id',
    'merchant_id',
    'user_id',
    'deeplink',
    'click_date',
    'source',
    'destination_url',
    'destination_hash',
    'createdAt',
    'updatedAt',
    '__v',
  ]);
  for (const row of rows) {
    const extra = Object.fromEntries(
      Object.entries(row).filter(([k]) => !KNOWN.has(k)),
    );
    const clickArr = Array.isArray(row.click_date)
      ? row.click_date.map((d) =>
          d instanceof Date ? d.toISOString() : String(d),
        )
      : null;
    await pool.query(
      `INSERT INTO ${table} (
        id, offer_id, offer_id_kind, merchant_id, user_id, user_id_kind,
        deeplink, click_date, click_date_kind, source, source_kind,
        destination_url, destination_url_kind, destination_hash, destination_hash_kind,
        created_at, updated_at, extra, version
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        $7, $8::timestamptz[], $9, $10, $11,
        $12, $13, $14, $15,
        $16::timestamptz, $17::timestamptz, $18::jsonb, $19
      )`,
      [
        row.id,
        row.offer_id ?? null,
        'offer_id' in row ? (row.offer_id === null ? 'null' : 'number') : null,
        row.merchant_id ?? null,
        row.user_id ?? null,
        'user_id' in row ? (row.user_id === null ? 'null' : 'objectid') : null,
        row.deeplink ?? null,
        clickArr,
        'click_date' in row
          ? row.click_date === null
            ? 'null'
            : 'array'
          : null,
        row.source ?? null,
        'source' in row ? (row.source === null ? 'null' : 'string') : null,
        row.destination_url ?? null,
        'destination_url' in row
          ? row.destination_url === null
            ? 'null'
            : 'string'
          : null,
        row.destination_hash ?? null,
        'destination_hash' in row
          ? row.destination_hash === null
            ? 'null'
            : 'string'
          : null,
        row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
        row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
        Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
        typeof row.__v === 'number' ? row.__v : null,
      ],
    );
  }
}

async function seedConversionRows(
  pool: Pool,
  schema: string,
  rows: readonly SeedRow[],
): Promise<void> {
  const table = `"${schema}".conversions`;
  for (const row of rows) {
    const absentKeys: string[] = [];
    const nullKeys: string[] = [];
    if (!('conversion_status' in row) || row.conversion_status === undefined) {
      absentKeys.push('conversion_status');
    }
    for (const [k, v] of Object.entries(row)) {
      if (v === null) nullKeys.push(k);
    }
    const extra: Record<string, unknown> = {};
    let addPointCol: boolean | null = null;
    if (typeof row.add_point === 'boolean') {
      addPointCol = row.add_point;
    } else if (row.add_point !== undefined && row.add_point !== null) {
      extra.add_point = row.add_point;
    }

    await pool.query(
      `INSERT INTO ${table} (
        id, conversion_id, provider_account, provider_conversion_id,
        offer_id, offer_name, merchant_id, source, user_id,
        adv_sub1, adv_sub2, adv_sub3, adv_sub4, adv_sub5,
        aff_sub1, aff_sub2, aff_sub3, aff_sub4, aff_sub5,
        affiliate_remarks, rejection_reason_type,
        currency, sale_amount, payout, base_payout, bonus_payout,
        conversion_status, datetime_conversion,
        add_point, flag_reason, raw, extra,
        stored_absent_keys, stored_null_keys
      ) VALUES (
        $1, $2, $3, $4,
        $5, $6, $7, $8, $9,
        $10, $11, $12, $13, $14,
        $15, $16, $17, $18, $19,
        $20, $21,
        $22, $23, $24, $25, $26,
        $27, $28::timestamptz,
        $29, $30, $31::jsonb, $32::jsonb,
        $33::text[], $34::text[]
      )`,
      [
        row.id,
        row.conversion_id,
        row.provider_account ?? null,
        row.provider_conversion_id ?? null,
        row.offer_id,
        row.offer_name,
        row.merchant_id,
        row.source ?? null,
        row.user_id ?? null,
        row.adv_sub1 ?? null,
        row.adv_sub2 ?? null,
        row.adv_sub3 ?? null,
        row.adv_sub4 ?? null,
        row.adv_sub5 ?? null,
        row.aff_sub1 ?? null,
        row.aff_sub2 ?? null,
        row.aff_sub3 ?? null,
        row.aff_sub4 ?? null,
        row.aff_sub5 ?? null,
        row.affiliate_remarks ?? null,
        row.rejection_reason_type ?? null,
        row.currency ?? 'USD',
        String(row.sale_amount ?? 0),
        String(row.payout ?? 0),
        row.base_payout === undefined ? null : String(row.base_payout),
        row.bonus_payout === undefined ? null : String(row.bonus_payout),
        row.conversion_status === undefined
          ? ''
          : String(row.conversion_status),
        row.datetime_conversion instanceof Date
          ? row.datetime_conversion.toISOString()
          : new Date().toISOString(),
        addPointCol,
        row.flag_reason ?? null,
        row.raw !== undefined ? JSON.stringify(row.raw) : null,
        Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
        absentKeys.length > 0 ? absentKeys : null,
        nullKeys.length > 0 ? nullKeys : null,
      ],
    );
  }
}

function buildReadHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): ClickPreflightContractHarness &
  CachedDestinationContractHarness &
  MemberConversionContractHarness {
  const adapter = new PostgresInvolveReadAdapter(pool, schema);
  const brokenAdapter = new PostgresInvolveReadAdapter(pool, brokenSchema);

  return {
    supportsDuplicateSameSourceOfferId: false,
    port: () => adapter,
    brokenPort: () => brokenAdapter,
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".offers, "${schema}".fee_rates, "${schema}".involve_shops, "${schema}".deeplinks, "${schema}".conversions`,
      );
    },
    seedOffers: (rows) => seedOfferRows(pool, schema, rows),
    seedFeeRates: (rows) => seedFeeRateRows(pool, schema, rows),
    seedInvolveShops: (rows) => seedInvolveShopRows(pool, schema, rows),
    seedDeeplinks: (rows) => seedDeeplinkRows(pool, schema, rows),
    seedConversions: (rows) => seedConversionRows(pool, schema, rows),
  };
}

function buildCashbackAllowedHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): OfferCashbackAllowedContractHarness {
  const adapter = new PostgresInvolveReadAdapter(pool, schema);
  const brokenAdapter = new PostgresInvolveReadAdapter(pool, brokenSchema);
  return {
    port: () => adapter.offerCashbackAllowedReads(),
    brokenPort: () => brokenAdapter.offerCashbackAllowedReads(),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".offers`);
    },
    insertOffer: async (doc) => {
      await seedOfferRows(pool, schema, [
        { id: randomBytes(12).toString('hex'), ...doc },
      ]);
    },
    storedOffers: async () => {
      const { rows } = await pool.query<Record<string, unknown>>(
        `SELECT offer_id, source, provider_offer_id, provider_offer_id_kind,
                provider_offer_id_raw, cashback_allowed, stored_null_keys
         FROM "${schema}".offers`,
      );
      return rows.map((r) => {
        const nullKeys = new Set((r.stored_null_keys as string[] | null) ?? []);
        const out: Record<string, unknown> = {
          offer_id: Number(r.offer_id),
        };
        if (r.source !== null) out.source = r.source;
        if (r.provider_offer_id !== null) {
          out.provider_offer_id = Number(r.provider_offer_id);
        } else if (
          r.provider_offer_id_kind === 'string' &&
          typeof r.provider_offer_id_raw === 'string'
        ) {
          out.provider_offer_id = r.provider_offer_id_raw;
        }
        if (r.cashback_allowed !== null) {
          out.cashback_allowed = r.cashback_allowed;
        } else if (nullKeys.has('cashback_allowed')) {
          out.cashback_allowed = null;
        }
        return out;
      });
    },
  };
}

describePostgres(
  'PostgresInvolveReadAdapter contract against PostgreSQL (#6465 Parts 4, 5a, 5b)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      pool = server.newPool(4);
      schema = await server.createSchema('involveread');
      brokenSchema = await server.createSchema('involvereadbroken');
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    describeInvolveReadPortContract('PostgreSQL', () =>
      buildReadHarness(pool, schema, brokenSchema),
    );
    describeClickPreflightContract('PostgreSQL', () =>
      buildReadHarness(pool, schema, brokenSchema),
    );
    describeCachedDestinationContract('PostgreSQL', () =>
      buildReadHarness(pool, schema, brokenSchema),
    );
    describeOfferCashbackAllowedPortContract('PostgreSQL', () =>
      buildCashbackAllowedHarness(pool, schema, brokenSchema),
    );
    describeMemberConversionContract('PostgreSQL', () =>
      buildReadHarness(pool, schema, brokenSchema),
    );

    describeZones(`with the database TimeZone ${ZONE}`, () => {
      let zonePool: Pool;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const current = await pool.query<{ name: string }>(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = current.rows[0].name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonePool = server.newPool(4);
        const tzRow = await zonePool.query<{ tz: string }>(
          "SELECT current_setting('TIMEZONE') AS tz",
        );
        expect(tzRow.rows[0].tz).toBe(ZONE);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describeInvolveReadPortContract('PostgreSQL America/New_York', () =>
        buildReadHarness(zonePool, schema, brokenSchema),
      );
      describeClickPreflightContract('PostgreSQL America/New_York', () =>
        buildReadHarness(zonePool, schema, brokenSchema),
      );
      describeCachedDestinationContract('PostgreSQL America/New_York', () =>
        buildReadHarness(zonePool, schema, brokenSchema),
      );
      describeOfferCashbackAllowedPortContract(
        'PostgreSQL America/New_York',
        () => buildCashbackAllowedHarness(zonePool, schema, brokenSchema),
      );
      describeMemberConversionContract('PostgreSQL America/New_York', () =>
        buildReadHarness(zonePool, schema, brokenSchema),
      );
    });

    describe('offers compat-marker regression (#592)', () => {
      it('distinguishes numeric vs string provider_offer_id, emits explicit null, and filters non-string source or non-numeric offer_id', async () => {
        const offersTable = `"${schema}".offers`;
        await pool.query(`TRUNCATE ${offersTable} CASCADE`);
        await pool.query(
          `INSERT INTO ${offersTable} (
            id, source, source_kind, offer_id, offer_id_kind, offer_id_raw,
            provider_offer_id, provider_offer_id_kind, provider_offer_id_raw,
            stored_null_keys
          ) VALUES
            ('aaaa00000000000000000001', 'involve', 'string', 1001, 'number', NULL, 55, 'number', NULL, NULL),
            ('aaaa00000000000000000002', NULL, NULL, 1001, 'number', NULL, NULL, 'string', '"55"'::jsonb, NULL),
            ('aaaa00000000000000000003', 'involve', 'string', 1002, 'number', NULL, NULL, 'null', NULL, ARRAY['provider_offer_id']::text[]),
            ('aaaa00000000000000000004', NULL, NULL, 1002, NULL, NULL, NULL, NULL, NULL, ARRAY['provider_offer_id']::text[]),
            ('aaaa00000000000000000005', 'involve', 'null', 1003, 'number', NULL, 99, 'number', NULL, NULL),
            ('aaaa00000000000000000006', 'involve', 'string', NULL, 'string', '"1004"'::jsonb, 77, 'number', NULL, NULL)`,
        );

        const adapter = new PostgresInvolveReadAdapter(pool, schema);
        const reads = adapter.offerCashbackAllowedReads();
        const ids1001 = await reads.distinctInvolveProviderOfferIds(1001);
        expect(ids1001).toHaveLength(2);
        expect(ids1001).toContain(55);
        expect(ids1001).toContain('55');

        const ids1002 = await reads.distinctInvolveProviderOfferIds(1002);
        expect(ids1002).toEqual([null]);

        expect(await reads.distinctInvolveProviderOfferIds(1003)).toEqual([]);
        expect(await reads.distinctInvolveProviderOfferIds(1004)).toEqual([]);
        await pool.query(`TRUNCATE ${offersTable} CASCADE`);
      });
    });
  },
);
