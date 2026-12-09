import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import type { PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeGolinkPortContract } from './golink.port.contract';
import { PostgresGolinkAdapter } from './golink.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[golink postgres spec] skipped: ${skipReason}`);
}

type Pool = ReturnType<TestPostgres['newPool']>;

let nextSeq = 0;

function nextHexId(): string {
  nextSeq += 1;
  return nextSeq.toString(16).padStart(24, '0');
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
       logo, logo_circle, logo_mobile, logo_desktop, banner, banner_mobile,
       merchant_domains, countries_iso, is_global,
       disabled, status, partner_availability, cashback_allowed,
       tracking_link, preview_url, commissions, special_commissions,
       validation_terms, payment_terms, description
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8::numeric, $9::jsonb,
       $10, $11, $12, $13, $14, $15,
       $16::text[], $17::jsonb, $18,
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
      doc.logo ?? null,
      doc.logo_circle ?? null,
      doc.logo_mobile ?? null,
      doc.logo_desktop ?? null,
      doc.banner ?? null,
      doc.banner_mobile ?? null,
      Array.isArray(doc.merchant_domains) ? doc.merchant_domains : null,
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

describePostgres('PostgresGolinkAdapter on PostgreSQL', () => {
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
    await pool.query(
      `CREATE VIEW "${brokenSchema}".offers AS
         SELECT ''::text AS id, 0::bigint AS offer_id, 0::bigint AS merchant_id,
                ''::text AS source, ''::text AS offer_name,
                ''::text AS offer_name_display, ''::text AS lookup_value,
                0::numeric AS commission_store, NULL::jsonb AS product_type,
                ''::text AS logo, ''::text AS logo_circle,
                ''::text AS logo_mobile, ''::text AS logo_desktop,
                ''::text AS banner, ''::text AS banner_mobile,
                NULL::text[] AS merchant_domains, NULL::jsonb AS countries_iso,
                false AS is_global, false AS disabled, ''::text AS status,
                ''::text AS partner_availability, true AS cashback_allowed
         WHERE 1 / 0 = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  const harness = (activePool: () => Pool) => ({
    port: () => new PostgresGolinkAdapter(activePool(), schema),
    reset: async () => {
      nextSeq = 0;
      await activePool().query(`TRUNCATE "${schema}".offers`);
    },
    insertOffer: async (doc: Record<string, unknown>) => {
      await seedOffer(activePool(), schema, doc);
    },
    brokenPort: () => new PostgresGolinkAdapter(activePool(), brokenSchema),
  });

  describeGolinkPortContract('PostgreSQL', () => harness(() => pool));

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

    describeGolinkPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(() => zonePool),
    );
  });

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const connection = {} as PgConnection;
    expect(() => new PostgresGolinkAdapter(connection, 'Bad-Schema')).toThrow(
      /schema/,
    );
  });
});
