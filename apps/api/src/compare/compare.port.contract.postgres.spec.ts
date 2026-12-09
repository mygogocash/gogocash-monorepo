import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import type { PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeComparePortContract } from './compare.port.contract';
import { PostgresCompareAdapter } from './compare.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[compare postgres spec] skipped: ${skipReason}`);
}

type Pool = ReturnType<TestPostgres['newPool']>;

let nextSeq = 0;

function nextHexId(): string {
  nextSeq += 1;
  return nextSeq.toString(16).padStart(24, '0');
}

const FEE_KNOWN_KEYS = new Set([
  '_id',
  'system',
  'max_cap',
  'createdAt',
  'updatedAt',
]);

async function seedFee(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const id = typeof doc._id === 'string' ? doc._id : nextHexId();
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc)) {
    if (!FEE_KNOWN_KEYS.has(k) && v !== undefined) {
      extra[k] = v;
    }
  }
  const hasSystem = 'system' in doc;
  const sysNum = typeof doc.system === 'number' ? String(doc.system) : null;
  const sysKind =
    doc.system === null
      ? 'null'
      : typeof doc.system === 'string'
        ? 'text'
        : sysNum !== null
          ? 'number'
          : null;
  const sysRaw = typeof doc.system === 'string' ? doc.system : null;

  const hasMaxCap = 'max_cap' in doc;
  const capNum = typeof doc.max_cap === 'number' ? String(doc.max_cap) : null;
  const capKind =
    doc.max_cap === null
      ? 'null'
      : typeof doc.max_cap === 'string'
        ? 'text'
        : capNum !== null
          ? 'number'
          : null;
  const capRaw = typeof doc.max_cap === 'string' ? doc.max_cap : null;

  await pool.query(
    `INSERT INTO "${schema}".fee_rates (
       id,
       system, system_stored, system_kind, system_raw,
       max_cap, max_cap_stored, max_cap_kind, max_cap_raw,
       extra
     ) VALUES (
       $1,
       $2::numeric, $3, $4, $5,
       $6::numeric, $7, $8, $9,
       $10::jsonb
     )`,
    [
      id,
      sysNum,
      hasSystem ? true : null,
      sysKind,
      sysRaw,
      capNum,
      hasMaxCap ? true : null,
      capKind,
      capRaw,
      JSON.stringify(extra),
    ],
  );
}

async function seedOffer(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const id = typeof doc._id === 'string' ? doc._id : nextHexId();
  await pool.query(
    `INSERT INTO "${schema}".offers (
       id, offer_id, merchant_id, source, offer_name, offer_name_display,
       lookup_value, commission_store, product_type,
       max_cap, upsize_max_cap,
       upsize_start_date, upsize_end_date, upsize_start_time, upsize_end_time,
       competitor_rates,
       countries_iso, is_global,
       disabled, status, partner_availability, cashback_allowed,
       tracking_link, preview_url, commissions, special_commissions,
       validation_terms, payment_terms, description
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8::numeric, $9::jsonb,
       $10::numeric, $11::numeric,
       $12, $13, $14, $15,
       $16::jsonb,
       $17::jsonb, $18,
       $19, $20, $21, $22,
       $23, $24, $25::jsonb, $26::jsonb,
       $27::numeric, $28::numeric, $29
     )`,
    [
      id,
      doc.offer_id ?? null,
      doc.merchant_id ?? null,
      doc.source ?? null,
      doc.offer_name ?? null,
      doc.offer_name_display ?? null,
      doc.lookup_value ?? null,
      doc.commission_store !== undefined && doc.commission_store !== null
        ? String(doc.commission_store)
        : null,
      doc.product_type !== undefined ? JSON.stringify(doc.product_type) : null,
      doc.max_cap !== undefined && doc.max_cap !== null
        ? String(doc.max_cap)
        : null,
      doc.upsize_max_cap !== undefined && doc.upsize_max_cap !== null
        ? String(doc.upsize_max_cap)
        : null,
      doc.upsize_start_date ?? null,
      doc.upsize_end_date ?? null,
      doc.upsize_start_time ?? null,
      doc.upsize_end_time ?? null,
      doc.competitor_rates !== undefined
        ? JSON.stringify(doc.competitor_rates)
        : null,
      doc.countries_iso !== undefined
        ? JSON.stringify(doc.countries_iso)
        : null,
      doc.is_global ?? null,
      doc.disabled ?? null,
      doc.status ?? null,
      doc.partner_availability ?? null,
      doc.cashback_allowed ?? null,
      doc.tracking_link ?? null,
      doc.preview_url ?? null,
      doc.commissions !== undefined ? JSON.stringify(doc.commissions) : null,
      doc.special_commissions !== undefined
        ? JSON.stringify(doc.special_commissions)
        : null,
      doc.validation_terms !== undefined && doc.validation_terms !== null
        ? String(doc.validation_terms)
        : null,
      doc.payment_terms !== undefined && doc.payment_terms !== null
        ? String(doc.payment_terms)
        : null,
      doc.description ?? null,
    ],
  );
}

describePostgres('PostgresCompareAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    await applyMigrationFile(pool, '0005_core_users.sql', schema);
    await applyMigrationFile(pool, '0033_offers.sql', schema);
    await applyMigrationFile(pool, '0034_fee_rates.sql', schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".offers AS
         SELECT ''::text AS id, 0::bigint AS offer_id, 0::bigint AS merchant_id,
                ''::text AS source, ''::text AS offer_name,
                ''::text AS offer_name_display, ''::text AS lookup_value,
                0::numeric AS commission_store, NULL::jsonb AS product_type,
                0::numeric AS max_cap, 0::numeric AS upsize_max_cap,
                ''::text AS upsize_start_date, ''::text AS upsize_end_date,
                ''::text AS upsize_start_time, ''::text AS upsize_end_time,
                NULL::jsonb AS competitor_rates,
                NULL::jsonb AS countries_iso,
                false AS is_global, false AS disabled, ''::text AS status,
                ''::text AS partner_availability, true AS cashback_allowed
         WHERE 1 / 0 = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".fee_rates AS
         SELECT 1::bigint AS row_id, ''::text AS id,
                0::numeric AS system, true AS system_stored, ''::text AS system_kind, ''::text AS system_raw,
                0::numeric AS store, ''::text AS store_kind, ''::text AS store_raw,
                0::numeric AS minimum_withdraw, ''::text AS minimum_withdraw_kind, ''::text AS minimum_withdraw_raw,
                0::numeric AS minimum_withdraw_thb, ''::text AS minimum_withdraw_thb_kind, ''::text AS minimum_withdraw_thb_raw,
                0::numeric AS minimum_withdraw_usd, ''::text AS minimum_withdraw_usd_kind, ''::text AS minimum_withdraw_usd_raw,
                0::numeric AS fee_withdraw_thb, ''::text AS fee_withdraw_thb_kind, ''::text AS fee_withdraw_thb_raw,
                0::numeric AS fee_withdraw_usd, ''::text AS fee_withdraw_usd_kind, ''::text AS fee_withdraw_usd_raw,
                0::numeric AS max_cap, true AS max_cap_stored, ''::text AS max_cap_kind, ''::text AS max_cap_raw,
                NULL::jsonb AS withdraw_regions, ''::text AS global_max_cap_mode,
                0::numeric AS global_max_cap_percent, ''::text AS global_max_cap_percent_kind, ''::text AS global_max_cap_percent_raw,
                0::numeric AS global_max_cap_amount, ''::text AS global_max_cap_amount_kind, ''::text AS global_max_cap_amount_raw,
                ''::text AS global_max_cap_currency,
                0::numeric AS global_withdraw_fee, ''::text AS global_withdraw_fee_kind, ''::text AS global_withdraw_fee_raw,
                0::numeric AS global_minimum_withdraw, ''::text AS global_minimum_withdraw_kind, ''::text AS global_minimum_withdraw_raw,
                ''::text AS global_withdraw_currency,
                0::integer AS withdraw_processing_days_min, 0::integer AS withdraw_processing_days_max,
                0::numeric AS referral_bonus_percent, true AS referral_bonus_percent_stored, ''::text AS referral_bonus_percent_kind, ''::text AS referral_bonus_percent_raw,
                now() AS created_at, now() AS updated_at, '{}'::jsonb AS extra
         WHERE 1 / 0 = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  const harness = (activePool: () => Pool) => ({
    port: () => new PostgresCompareAdapter(activePool(), schema),
    reset: async () => {
      nextSeq = 0;
      await activePool().query(
        `TRUNCATE "${schema}".offers, "${schema}".fee_rates`,
      );
    },
    insertFee: async (doc: Record<string, unknown>) => {
      await seedFee(activePool(), schema, doc);
    },
    insertOffer: async (doc: Record<string, unknown>) => {
      await seedOffer(activePool(), schema, doc);
    },
    freshId: () => nextHexId(),
    brokenFeePort: () =>
      new PostgresCompareAdapter(activePool(), schema, {
        feeRatesSchema: brokenSchema,
      }),
    brokenOfferPort: () =>
      new PostgresCompareAdapter(activePool(), schema, {
        offersSchema: brokenSchema,
      }),
  });

  describeComparePortContract('PostgreSQL', () => harness(() => pool));

  describe('with session TimeZone = America/New_York', () => {
    const ZONE = 'America/New_York';
    let zonePool: Pool;
    let database: string;

    beforeAll(async () => {
      const current = await pool.query(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = (current.rows[0] as { name: string }).name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      zonePool = server.newPool();
    });

    afterAll(async () => {
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeComparePortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(() => zonePool),
    );
  });

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const connection = {} as PgConnection;
    expect(() => new PostgresCompareAdapter(connection, 'Bad-Schema')).toThrow(
      /schema/,
    );
  });
});
