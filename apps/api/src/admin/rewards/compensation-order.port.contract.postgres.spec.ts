import { randomBytes } from 'node:crypto';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  type PgPoolConnection,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeCompensationOrderPortContract,
  type CompensationOrderContractHarness,
  type CompensationOrderStore,
} from './compensation-order.port.contract';
import { PostgresCompensationOrderAdapter } from './compensation-order.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[compensation-order postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

const TABLES = {
  offers: 'offers',
  walletAdjustments: 'wallet_adjustments',
  conversions: 'conversions',
  missionOrders: 'mission_orders',
} as const;

function asIso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return null;
}

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): CompensationOrderContractHarness {
  const txPort = new DirectPgTransactionAdapter(pool);
  let nextConvId = 90_000;

  return {
    omitVersion: true,
    supportsExplicitNullOfferSource: false,
    supportsNonNumericMerchantId: false,
    claimOfferIdIsString: true,
    requiresAdjustmentColumns: true,
    port: () => new PostgresCompensationOrderAdapter(pool, schema),
    transactions: () => txPort,
    reset: async () => {
      nextConvId = 90_000;
      await pool.query(
        `TRUNCATE "${schema}".${TABLES.offers},
                  "${schema}".${TABLES.walletAdjustments},
                  "${schema}".${TABLES.conversions},
                  "${schema}".${TABLES.missionOrders} CASCADE`,
      );
    },
    store: async (kind: CompensationOrderStore, ...rows) => {
      for (const row of rows) {
        const id = row._id
          ? String(row._id).toLowerCase()
          : randomBytes(12).toString('hex');
        switch (kind) {
          case 'offers':
            await pool.query(
              `INSERT INTO "${schema}".${TABLES.offers} (
                 id, offer_id, merchant_id, offer_name, source, status,
                 created_at, updated_at
               ) VALUES (
                 $1, $2::bigint, $3::bigint, $4, $5, $6,
                 $7::timestamptz, $8::timestamptz
               )`,
              [
                id,
                typeof row.offer_id === 'number' ? row.offer_id : null,
                typeof row.merchant_id === 'number' ? row.merchant_id : null,
                typeof row.offer_name === 'string' ? row.offer_name : null,
                typeof row.source === 'string' ? row.source : null,
                typeof row.status === 'string' ? row.status : null,
                asIso(row.createdAt),
                asIso(row.updatedAt),
              ],
            );
            break;
          case 'walletAdjustments': {
            const co = (row.compensation_order ?? undefined) as
              Record<string, unknown> | undefined;
            await pool.query(
              `INSERT INTO "${schema}".${TABLES.walletAdjustments} (
                 id, user_id, type, amount, currency, reason, reward_kind,
                 reference,
                 compensation_order_partner,
                 compensation_order_shop_offer_id,
                 compensation_order_shop_merchant_id,
                 compensation_order_shop_name,
                 compensation_order_order_number,
                 compensation_order_order_number_key,
                 admin_id, admin_name, idempotency_key, idempotency_effect_hash,
                 created_at, updated_at
               ) VALUES (
                 $1, $2, $3, $4::numeric, $5, $6, $7,
                 $8, $9, $10::bigint, $11::bigint, $12, $13, $14,
                 $15, $16, $17, $18, $19::timestamptz, $20::timestamptz
               )`,
              [
                id,
                String(row.user_id).toLowerCase(),
                typeof row.type === 'string' ? row.type : 'credit',
                typeof row.amount === 'number' ? row.amount : 100,
                typeof row.currency === 'string' ? row.currency : null,
                typeof row.reason === 'string' ? row.reason : 'reason',
                typeof row.reward_kind === 'string' ? row.reward_kind : null,
                typeof row.reference === 'string' ? row.reference : null,
                co && typeof co.partner === 'string' ? co.partner : null,
                co && typeof co.shop_offer_id === 'number'
                  ? co.shop_offer_id
                  : null,
                co && typeof co.shop_merchant_id === 'number'
                  ? co.shop_merchant_id
                  : null,
                co && typeof co.shop_name === 'string' ? co.shop_name : null,
                co && typeof co.order_number === 'string'
                  ? co.order_number
                  : null,
                co && typeof co.order_number_key === 'string'
                  ? co.order_number_key
                  : null,
                typeof row.admin_id === 'string' ? row.admin_id : 'admin-1',
                typeof row.admin_name === 'string' ? row.admin_name : 'Admin',
                typeof row.idempotency_key === 'string'
                  ? row.idempotency_key
                  : `key-${id}`,
                typeof row.idempotency_effect_hash === 'string'
                  ? row.idempotency_effect_hash
                  : `hash-${id}`,
                asIso(row.createdAt),
                asIso(row.updatedAt),
              ],
            );
            break;
          }
          case 'conversions': {
            const convId =
              typeof row.conversion_id === 'number'
                ? row.conversion_id
                : nextConvId++;
            await pool.query(
              `INSERT INTO "${schema}".${TABLES.conversions} (
                 id, conversion_id, offer_id, offer_name, merchant_id,
                 user_id, aff_sub1,
                 adv_sub1, adv_sub2, adv_sub3, adv_sub4, adv_sub5,
                 provider_conversion_id,
                 quest_synthetic_reward, reward_idempotency_key,
                 quest_payout_key, conversion_status, datetime_conversion,
                 currency, sale_amount, payout, created_at
               ) VALUES (
                 $1, $2::bigint, $3::bigint, $4, $5::bigint,
                 $6, $7,
                 $8, $9, $10, $11, $12,
                 $13, $14, $15, $16, $17, $18::timestamptz,
                 $19, $20::numeric, $21::numeric, $22::timestamptz
               )`,
              [
                id,
                convId,
                typeof row.offer_id === 'number' ? row.offer_id : 64_170,
                typeof row.offer_name === 'string'
                  ? row.offer_name
                  : 'Synthetic Shop 1',
                typeof row.merchant_id === 'number' ? row.merchant_id : 7001,
                row.user_id ? String(row.user_id).toLowerCase() : null,
                typeof row.aff_sub1 === 'string' ? row.aff_sub1 : null,
                typeof row.adv_sub1 === 'string' ? row.adv_sub1 : null,
                typeof row.adv_sub2 === 'string' ? row.adv_sub2 : null,
                typeof row.adv_sub3 === 'string' ? row.adv_sub3 : null,
                typeof row.adv_sub4 === 'string' ? row.adv_sub4 : null,
                typeof row.adv_sub5 === 'string' ? row.adv_sub5 : null,
                typeof row.provider_conversion_id === 'string'
                  ? row.provider_conversion_id
                  : null,
                typeof row.quest_synthetic_reward === 'boolean'
                  ? row.quest_synthetic_reward
                  : null,
                typeof row.reward_idempotency_key === 'string'
                  ? row.reward_idempotency_key
                  : null,
                typeof row.quest_payout_key === 'string'
                  ? row.quest_payout_key
                  : null,
                typeof row.conversion_status === 'string'
                  ? row.conversion_status
                  : 'pending',
                asIso(row.datetime_conversion) ?? new Date().toISOString(),
                typeof row.currency === 'string' ? row.currency : 'THB',
                typeof row.sale_amount === 'number' ? row.sale_amount : 0,
                typeof row.payout === 'number' ? row.payout : 0,
                asIso(row.createdAt),
              ],
            );
            break;
          }
          case 'missionOrders':
            await pool.query(
              `INSERT INTO "${schema}".${TABLES.missionOrders} (
                 id, user_id, user_id_kind, offer_id, offer_id_kind,
                 order_id, order_id_legacy, status, note,
                 created_at, created_at_kind, updated_at
               ) VALUES (
                 $1, $2, $3, $4, $5,
                 $6, $7, $8, $9,
                 $10::timestamptz, $11, $12::timestamptz
               )`,
              [
                id,
                row.user_id ? String(row.user_id).toLowerCase() : null,
                row.user_id ? 'objectid' : null,
                row.offer_id !== undefined && row.offer_id !== null
                  ? String(row.offer_id)
                  : null,
                row.offer_id !== undefined && row.offer_id !== null
                  ? 'string'
                  : null,
                typeof row.order_id === 'string' ? row.order_id : null,
                typeof row.orderId === 'string' ? row.orderId : null,
                typeof row.status === 'string' ? row.status : null,
                typeof row.note === 'string' ? row.note : null,
                asIso(row.createdAt),
                row.createdAt ? 'date' : null,
                asIso(row.updatedAt),
              ],
            );
            break;
        }
      }
    },
    brokenPort: () => new PostgresCompensationOrderAdapter(pool, brokenSchema),
    expectStoreError: (error) => {
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(TypeError);
    },
  };
}

describePostgres('PostgresCompensationOrderAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('comporder');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${TABLES.offers} AS
       SELECT (1 / 0)::text AS id, 0::bigint AS offer_id, 0::bigint AS merchant_id,
              ''::text AS offer_name, ''::text AS source
       WHERE (1 / 0) = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${TABLES.walletAdjustments} AS
       SELECT (1 / 0)::text AS id, ''::text AS user_id, ''::text AS type,
              ''::text AS reward_kind, ''::text AS compensation_order_order_number_key,
              now() AS created_at
       WHERE (1 / 0) = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${TABLES.conversions} AS
       SELECT (1 / 0)::text AS id, ''::text AS user_id, ''::text AS aff_sub1,
              ''::text AS adv_sub1, ''::text AS adv_sub2, ''::text AS adv_sub3,
              ''::text AS adv_sub4, ''::text AS adv_sub5
       WHERE (1 / 0) = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${TABLES.missionOrders} AS
       SELECT (1 / 0)::text AS id, ''::text AS user_id, ''::text AS user_id_kind,
              ''::text AS status, ''::text AS order_id, ''::text AS order_id_legacy
       WHERE (1 / 0) = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeCompensationOrderPortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as PgPoolConnection;
    expect(
      () => new PostgresCompensationOrderAdapter(client, 'a"; DROP'),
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

    describeCompensationOrderPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema),
    );
  });
});
