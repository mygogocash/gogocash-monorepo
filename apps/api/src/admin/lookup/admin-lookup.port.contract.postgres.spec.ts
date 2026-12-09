import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeAdminLookupPortContract,
  type AdminLookupContractHarness,
} from './admin-lookup.port.contract';
import { PostgresAdminLookupAdapter } from './admin-lookup.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-lookup postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function createBrokenPool(): Pool {
  const err = Object.assign(new Error('postgres connection refused'), {
    code: 'ECONNREFUSED',
  });
  const reject = () => Promise.reject(err);
  return {
    query: reject,
    connect: reject,
  } as unknown as Pool;
}

describePostgres('PostgresAdminLookupAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  let adapter: PostgresAdminLookupAdapter;
  let broken: PostgresAdminLookupAdapter;
  let syntheticSeq = 0;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('adminlookup');
    brokenSchema = await server.createSchema('adminlookupbroken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".conversions AS
       SELECT
         NULL::bigint AS merchant_id,
         NULL::text AS offer_name,
         NULL::text AS adv_sub1,
         NULL::text AS adv_sub2,
         NULL::text AS adv_sub3,
         NULL::text AS adv_sub4,
         NULL::text AS adv_sub5,
         NULL::bigint AS conversion_id,
         NULL::text AS conversion_id_kind,
         NULL::jsonb AS conversion_id_raw,
         NULL::text AS provider_conversion_id,
         NULL::boolean AS quest_synthetic_reward,
         NULL::text AS reward_idempotency_key,
         NULL::text AS quest_payout_key,
         NULL::text AS conversion_status,
         NULL::timestamptz AS datetime_conversion,
         NULL::text AS datetime_conversion_kind,
         NULL::jsonb AS datetime_conversion_raw,
         NULL::text AS user_id,
         NULL::text AS user_id_kind,
         NULL::jsonb AS user_id_raw,
         NULL::text AS market,
         NULL::text[] AS order_number_keys,
         NULL::text[] AS stored_null_keys,
         NULL::text[] AS stored_absent_keys
       WHERE (1 / 0) = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".withdraws AS
       SELECT
         NULL::text AS id,
         NULL::text AS user_id,
         NULL::text AS user_id_kind,
         NULL::jsonb AS user_id_raw,
         NULL::text AS status,
         NULL::text AS market,
         NULL::timestamptz AS created_at,
         NULL::text AS created_at_kind,
         NULL::jsonb AS created_at_raw,
         NULL::text[] AS stored_null_keys,
         NULL::text[] AS stored_absent_keys
       WHERE (1 / 0) = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".mission_orders AS
       SELECT
         NULL::text AS id,
         NULL::text AS user_id,
         NULL::text AS user_id_kind,
         NULL::jsonb AS user_id_raw,
         NULL::text AS order_id,
         NULL::text AS order_id_legacy,
         NULL::text AS status,
         NULL::timestamptz AS created_at,
         NULL::text AS created_at_kind,
         NULL::jsonb AS created_at_raw,
         NULL::jsonb AS offer_snapshot
       WHERE (1 / 0) = 0`,
    );
    adapter = new PostgresAdminLookupAdapter(pool, schema);
    broken = new PostgresAdminLookupAdapter(createBrokenPool(), brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const harnessFor = (
    getPool: () => Pool,
    getAdapter: () => PostgresAdminLookupAdapter,
  ): AdminLookupContractHarness => {
    const conversionsTable = () => pgTable('conversions', schema);
    const withdrawsTable = () => pgTable('withdraws', schema);
    const claimsTable = () => pgTable('mission_orders', schema);
    const idToHex = (value: unknown): string =>
      value instanceof Types.ObjectId
        ? value.toHexString()
        : String(value).toLowerCase();

    return {
      supportsDuplicateConversionId: false,
      port: () => getAdapter(),
      brokenPort: () => broken,
      reset: async () => {
        syntheticSeq = 0;
        await getPool().query(
          `TRUNCATE TABLE "${schema}".conversions, "${schema}".withdraws, "${schema}".mission_orders`,
        );
      },
      store: async (kind, ...rows) => {
        for (const row of rows) {
          syntheticSeq += 1;
          const id = idToHex(row._id);
          if (kind === 'conversions') {
            const nullKeys: string[] = [];
            const absentKeys: string[] = [];
            const recordFieldNull = (key: string) => {
              if (!(key in row)) absentKeys.push(key);
              else if (row[key] === null) nullKeys.push(key);
            };
            for (const key of [
              'merchant_id',
              'offer_name',
              'adv_sub1',
              'adv_sub2',
              'adv_sub3',
              'adv_sub4',
              'adv_sub5',
              'conversion_id',
              'provider_conversion_id',
              'quest_synthetic_reward',
              'reward_idempotency_key',
              'quest_payout_key',
              'conversion_status',
              'datetime_conversion',
              'user_id',
              'market',
            ]) {
              recordFieldNull(key);
            }

            const convIdText = typeof row.conversion_id === 'string';
            const conversionId = convIdText
              ? -syntheticSeq
              : Number(row.conversion_id);
            const conversionIdKind = convIdText ? 'string' : null;
            const conversionIdRaw = convIdText
              ? JSON.stringify(row.conversion_id)
              : null;

            const userIdIsObj = row.user_id instanceof Types.ObjectId;
            const userIdHex = userIdIsObj
              ? (row.user_id as Types.ObjectId).toHexString()
              : null;
            const userIdKind = userIdIsObj
              ? null
              : row.user_id === null
                ? 'null'
                : typeof row.user_id === 'string'
                  ? 'string'
                  : null;
            const userIdRaw =
              typeof row.user_id === 'string'
                ? JSON.stringify(row.user_id)
                : null;

            const datetime =
              row.datetime_conversion instanceof Date
                ? row.datetime_conversion.toISOString()
                : new Date(0).toISOString();

            await getPool().query(
              pgSql`INSERT INTO ${conversionsTable()} (
                id, conversion_id, conversion_id_kind, conversion_id_raw,
                provider_conversion_id, offer_id, offer_name, market, merchant_id,
                adv_sub1, adv_sub2, adv_sub3, adv_sub4, adv_sub5,
                order_number_keys, user_id, user_id_kind, user_id_raw,
                conversion_status, datetime_conversion, currency, sale_amount, payout,
                quest_synthetic_reward, reward_idempotency_key, quest_payout_key,
                stored_null_keys, stored_absent_keys
              ) VALUES (
                ${id},
                ${conversionId},
                ${conversionIdKind},
                ${conversionIdRaw}::jsonb,
                ${(row.provider_conversion_id as string | undefined) ?? null},
                ${1},
                ${(row.offer_name as string | undefined) ?? 'Synthetic Shop'},
                ${(row.market as string | null | undefined) ?? null},
                ${Number(row.merchant_id ?? 1)},
                ${(row.adv_sub1 as string | undefined) ?? null},
                ${(row.adv_sub2 as string | undefined) ?? null},
                ${(row.adv_sub3 as string | undefined) ?? null},
                ${(row.adv_sub4 as string | undefined) ?? null},
                ${(row.adv_sub5 as string | undefined) ?? null},
                ${Array.isArray(row.order_number_keys) ? (row.order_number_keys as string[]) : null},
                ${userIdHex},
                ${userIdKind},
                ${userIdRaw}::jsonb,
                ${(row.conversion_status as string | undefined) ?? 'approved'},
                ${datetime}::timestamptz,
                ${'THB'},
                ${0},
                ${Number(row.payout_amount ?? 0)},
                ${typeof row.quest_synthetic_reward === 'boolean' ? row.quest_synthetic_reward : null},
                ${(row.reward_idempotency_key as string | undefined) ?? null},
                ${(row.quest_payout_key as string | undefined) ?? null},
                ${nullKeys.length ? nullKeys : null},
                ${absentKeys.length ? absentKeys : null}
              )`.compile(),
            );
          } else if (kind === 'payouts') {
            const nullKeys: string[] = [];
            const absentKeys: string[] = [];
            for (const key of ['user_id', 'status', 'market', 'createdAt']) {
              if (!(key in row)) absentKeys.push(key);
              else if (row[key] === null) nullKeys.push(key);
            }
            const userIdIsObj = row.user_id instanceof Types.ObjectId;
            const userIdHex = userIdIsObj
              ? (row.user_id as Types.ObjectId).toHexString()
              : '000000000000000000000000';
            const userIdKind = userIdIsObj
              ? null
              : typeof row.user_id === 'string'
                ? 'string'
                : 'null';
            const userIdRaw =
              typeof row.user_id === 'string'
                ? JSON.stringify(row.user_id)
                : null;
            const createdAt =
              row.createdAt instanceof Date &&
              !Number.isNaN(row.createdAt.getTime())
                ? row.createdAt.toISOString()
                : null;

            await getPool().query(
              pgSql`INSERT INTO ${withdrawsTable()} (
                id, amount_total, amount_net, percent_fee, status, method,
                user_id, user_id_kind, user_id_raw, conversion_id, currency,
                market, created_at, stored_null_keys, stored_absent_keys
              ) VALUES (
                ${id},
                ${100},
                ${Number(row.amount_net ?? 97)},
                ${3},
                ${(row.status as string | undefined) ?? 'paid'},
                ${'bank'},
                ${userIdHex},
                ${userIdKind},
                ${userIdRaw}::jsonb,
                ${[] as number[]},
                ${'THB'},
                ${(row.market as string | null | undefined) ?? null},
                ${createdAt}::timestamptz,
                ${nullKeys.length ? nullKeys : null},
                ${absentKeys.length ? absentKeys : null}
              )`.compile(),
            );
          } else if (kind === 'claims') {
            const userIdIsObj = row.user_id instanceof Types.ObjectId;
            const userIdValue = userIdIsObj
              ? (row.user_id as Types.ObjectId).toHexString()
              : typeof row.user_id === 'string'
                ? row.user_id
                : null;
            const userIdKind = userIdIsObj
              ? 'objectid'
              : typeof row.user_id === 'string'
                ? 'string'
                : row.user_id === null
                  ? 'null'
                  : null;
            const userIdRaw = null;
            const createdAt =
              row.createdAt instanceof Date &&
              !Number.isNaN(row.createdAt.getTime())
                ? row.createdAt.toISOString()
                : null;
            const createdAtKind = createdAt ? 'date' : null;

            await getPool().query(
              pgSql`INSERT INTO ${claimsTable()} (
                id, user_id, user_id_kind, user_id_raw,
                order_id, order_id_legacy, status, created_at, created_at_kind, offer_snapshot
              ) VALUES (
                ${id},
                ${userIdValue},
                ${userIdKind},
                ${userIdRaw}::jsonb,
                ${(row.order_id as string | undefined) ?? null},
                ${(row.orderId as string | undefined) ?? null},
                ${(row.status as string | undefined) ?? null},
                ${createdAt}::timestamptz,
                ${createdAtKind},
                ${row.offer_snapshot ? JSON.stringify(row.offer_snapshot) : null}::jsonb
              )`.compile(),
            );
          }
        }
      },
    };
  };

  describeAdminLookupPortContract('postgresql', () =>
    harnessFor(
      () => pool,
      () => adapter,
    ),
  );

  describeZones(`TZ=${ZONE}`, () => {
    const savedTz = process.env.TZ;
    let tzPool: Pool;
    let tzAdapter: PostgresAdminLookupAdapter;

    beforeAll(() => {
      process.env.TZ = ZONE;
      tzPool = server.newPool(2);
      tzAdapter = new PostgresAdminLookupAdapter(tzPool, schema);
    });

    afterAll(async () => {
      if (savedTz === undefined) delete process.env.TZ;
      else process.env.TZ = savedTz;
      await tzPool?.end();
    });

    describeAdminLookupPortContract(`postgresql (${ZONE})`, () =>
      harnessFor(
        () => tzPool,
        () => tzAdapter,
      ),
    );
  });

  it('rejects on a broken view rather than returning empty', async () => {
    const brokenViewAdapter = new PostgresAdminLookupAdapter(
      pool,
      brokenSchema,
    );
    await expect(
      brokenViewAdapter.findConversionsById('640206001', 'all', 10),
    ).rejects.toThrow();
    await expect(
      brokenViewAdapter.findPayoutById('640206030000000000000001', 'all'),
    ).rejects.toThrow();
    await expect(
      brokenViewAdapter.findClaimById('640206040000000000000001'),
    ).rejects.toThrow();
  });
});
