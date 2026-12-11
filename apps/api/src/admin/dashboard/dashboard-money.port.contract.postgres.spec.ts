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
  describeDashboardMoneyPortContract,
  type DashboardMoneyContractHarness,
  type DashboardMoneyStoreKind,
} from './dashboard-money.port.contract';
import { PostgresDashboardMoneyAdapter } from './dashboard-money.postgres.adapter';

const ZONE = 'America/New_York';
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePg = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[dashboard-money.postgres.spec] skipped: ${skipReason}`);
}
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function toHexId(val: unknown, fallbackSeed: number): string {
  if (val instanceof Types.ObjectId) return val.toHexString();
  if (typeof val === 'string' && OBJECT_ID_HEX.test(val)) {
    return val.toLowerCase();
  }
  return `d119${fallbackSeed.toString(16).padStart(20, '0')}`;
}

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

function encodeScalarNumber(
  row: Record<string, unknown>,
  field: string,
  nullKeys: string[],
  absentKeys: string[],
): { num: number; kind: string | null; raw: string | null } {
  if (!Object.prototype.hasOwnProperty.call(row, field)) {
    absentKeys.push(field);
    return { num: 0, kind: null, raw: null };
  }
  const v = row[field];
  if (v === null) {
    nullKeys.push(field);
    return { num: 0, kind: 'null', raw: null };
  }
  if (typeof v === 'number') {
    return { num: v, kind: 'number', raw: null };
  }
  if (typeof v === 'boolean') {
    return { num: 0, kind: 'boolean', raw: JSON.stringify(v) };
  }
  if (v instanceof Date) {
    return { num: 0, kind: 'date', raw: JSON.stringify(v.toISOString()) };
  }
  if (typeof v === 'string') {
    return { num: 0, kind: 'string', raw: JSON.stringify(v) };
  }
  return { num: 0, kind: null, raw: null };
}

describePg('PostgresDashboardMoneyAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  let adapter: PostgresDashboardMoneyAdapter;
  let broken: PostgresDashboardMoneyAdapter;
  let brokenViewAdapter: PostgresDashboardMoneyAdapter;
  let seedCounter = 1;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('dashmoney');
    brokenSchema = await server.createSchema('dashmoneybroken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    const brokenViews = [
      `CREATE VIEW "${brokenSchema}".fee_rates AS SELECT NULL::bigint AS row_id, NULL::text AS id, NULL::numeric AS system, NULL::boolean AS system_stored, NULL::text AS system_kind, NULL::text AS system_raw, NULL::numeric AS max_cap, NULL::boolean AS max_cap_stored, NULL::text AS max_cap_kind, NULL::text AS max_cap_raw WHERE (1 / 0) = 0`,
      `CREATE VIEW "${brokenSchema}".conversions AS SELECT NULL::text AS id, NULL::bigint AS conversion_id, NULL::bigint AS offer_id, NULL::bigint AS merchant_id, NULL::text AS source, NULL::text AS provider_account, NULL::text AS network_account, NULL::text AS offer_name, NULL::text AS market, NULL::text AS user_id, NULL::text AS user_id_kind, NULL::text AS aff_sub1, NULL::text AS conversion_status, NULL::jsonb AS conversion_status_raw, NULL::text AS currency, NULL::numeric AS sale_amount, NULL::text AS sale_amount_kind, NULL::jsonb AS sale_amount_raw, NULL::numeric AS payout, NULL::text AS payout_kind, NULL::jsonb AS payout_raw, NULL::boolean AS quest_synthetic_reward, NULL::bigint AS catalog_offer_id, NULL::text AS catalog_offer_source, NULL::numeric AS catalog_max_cap, NULL::text AS attribution_source, NULL::numeric AS terms_fee_percent, NULL::numeric AS terms_max_cap, NULL::numeric AS locked_cashback, NULL::text AS locked_cashback_kind, NULL::boolean AS upsize_window_matched, NULL::numeric AS upsize_max_cap_snapshot, NULL::timestamptz AS datetime_conversion, NULL::text AS datetime_conversion_kind, NULL::jsonb AS datetime_conversion_raw, NULL::timestamptz AS created_at, NULL::text AS created_at_kind, NULL::jsonb AS created_at_raw, NULL::text[] AS stored_null_keys, NULL::text[] AS stored_absent_keys WHERE (1 / 0) = 0`,
      `CREATE VIEW "${brokenSchema}".withdraws AS SELECT NULL::text AS id, NULL::text AS status, NULL::jsonb AS status_raw, NULL::numeric AS amount_total, NULL::jsonb AS amount_total_raw, NULL::numeric AS amount_net, NULL::text AS amount_net_kind, NULL::jsonb AS amount_net_raw, NULL::text AS currency, NULL::text AS currency_kind, NULL::jsonb AS currency_raw, NULL::text AS market, NULL::text AS parent_withdraw_id, NULL::timestamptz AS mycashback_voided_at, NULL::timestamptz AS created_at, NULL::text AS created_at_kind, NULL::jsonb AS created_at_raw, NULL::text[] AS stored_null_keys, NULL::text[] AS stored_absent_keys WHERE (1 / 0) = 0`,
      `CREATE VIEW "${brokenSchema}".offers AS SELECT NULL::text AS id, NULL::bigint AS seq, NULL::bigint AS offer_id, NULL::text AS source, NULL::numeric AS max_cap, NULL::text AS max_cap_kind, NULL::text[] AS stored_null_keys, NULL::numeric AS upsize_max_cap, NULL::text AS upsize_max_cap_kind, NULL::text AS upsize_start_date, NULL::text AS upsize_end_date, NULL::text AS upsize_start_time, NULL::text AS upsize_end_time, NULL::text AS logo_desktop, NULL::text AS logo_mobile, NULL::text AS logo_circle, NULL::text AS logo, NULL::text AS banner, NULL::text AS banner_mobile WHERE (1 / 0) = 0`,
    ];
    for (const ddl of brokenViews) {
      await pool.query(ddl);
    }
    adapter = new PostgresDashboardMoneyAdapter(pool, schema);
    broken = new PostgresDashboardMoneyAdapter(
      createBrokenPool(),
      brokenSchema,
    );
    brokenViewAdapter = new PostgresDashboardMoneyAdapter(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const harnessFor = (
    poolOf: () => Pool,
    portOf: () => PostgresDashboardMoneyAdapter,
  ): DashboardMoneyContractHarness => {
    const tbl = (name: string) => pgTable(name, schema);
    const reset = async () => {
      seedCounter = 1;
      await poolOf().query(
        `TRUNCATE TABLE "${schema}".fee_rates, "${schema}".conversions, "${schema}".withdraws, "${schema}".offers RESTART IDENTITY CASCADE`,
      );
    };

    const insertRow = async (
      kind: DashboardMoneyStoreKind,
      row: Record<string, unknown>,
    ) => {
      const seq = seedCounter++;
      const id = toHexId(row._id, seq);

      switch (kind) {
        case 'feeRates': {
          const hasSys = Object.prototype.hasOwnProperty.call(row, 'system');
          const sysVal = hasSys ? row.system : undefined;
          const sysNull = hasSys && sysVal === null;
          const sysText =
            hasSys && sysVal !== null && typeof sysVal !== 'number';
          const sysNum = typeof sysVal === 'number' ? sysVal : null;

          const hasCap = Object.prototype.hasOwnProperty.call(row, 'max_cap');
          const capVal = hasCap ? row.max_cap : undefined;
          const capNull = hasCap && capVal === null;
          const capText =
            hasCap && capVal !== null && typeof capVal !== 'number';
          const capNum = typeof capVal === 'number' ? capVal : null;

          await poolOf().query(
            pgSql`INSERT INTO ${tbl('fee_rates')} (
                id, system, system_stored, system_kind, system_raw,
                max_cap, max_cap_stored, max_cap_kind, max_cap_raw
              ) VALUES (
                ${id},
                ${sysNum},
                ${hasSys ? true : null},
                ${sysNull ? 'null' : sysText ? 'text' : sysNum !== null ? 'number' : null},
                ${sysText ? String(sysVal) : null},
                ${capNum},
                ${hasCap ? true : null},
                ${capNull ? 'null' : capText ? 'text' : capNum !== null ? 'number' : null},
                ${capText ? String(capVal) : null}
              )`.compile(),
          );
          break;
        }
        case 'offers': {
          const nullKeys: string[] = [];
          const hasMaxCap = Object.prototype.hasOwnProperty.call(
            row,
            'max_cap',
          );
          if (hasMaxCap && row.max_cap === null) nullKeys.push('max_cap');
          await poolOf().query(
            pgSql`INSERT INTO ${tbl('offers')} (
                id, seq, offer_id, source, offer_name,
                max_cap, max_cap_kind,
                upsize_max_cap, upsize_max_cap_kind,
                upsize_start_date, upsize_end_date, upsize_start_time, upsize_end_time,
                logo, logo_desktop, logo_mobile, logo_circle, banner, banner_mobile,
                stored_null_keys
              ) VALUES (
                ${id},
                ${seq},
                ${typeof row.offer_id === 'number' ? row.offer_id : null},
                ${typeof row.source === 'string' ? row.source : null},
                ${typeof row.offer_name === 'string' ? row.offer_name : null},
                ${typeof row.max_cap === 'number' ? row.max_cap : null},
                ${typeof row.max_cap === 'number' ? 'number' : hasMaxCap && row.max_cap === null ? 'null' : null},
                ${typeof row.upsize_max_cap === 'number' ? row.upsize_max_cap : null},
                ${typeof row.upsize_max_cap === 'number' ? 'number' : null},
                ${typeof row.upsize_start_date === 'string' ? row.upsize_start_date : null},
                ${typeof row.upsize_end_date === 'string' ? row.upsize_end_date : null},
                ${typeof row.upsize_start_time === 'string' ? row.upsize_start_time : null},
                ${typeof row.upsize_end_time === 'string' ? row.upsize_end_time : null},
                ${typeof row.logo === 'string' ? row.logo : null},
                ${typeof row.logo_desktop === 'string' ? row.logo_desktop : null},
                ${typeof row.logo_mobile === 'string' ? row.logo_mobile : null},
                ${typeof row.logo_circle === 'string' ? row.logo_circle : null},
                ${typeof row.banner === 'string' ? row.banner : null},
                ${typeof row.banner_mobile === 'string' ? row.banner_mobile : null},
                ${nullKeys.length ? nullKeys : null}::text[]
              )`.compile(),
          );
          break;
        }
        case 'withdraws': {
          const absentKeys: string[] = [];
          const nullKeys: string[] = [];
          const hasStatus = Object.prototype.hasOwnProperty.call(row, 'status');
          if (!hasStatus) absentKeys.push('status');
          else if (row.status === null) nullKeys.push('status');

          const hasCurr = Object.prototype.hasOwnProperty.call(row, 'currency');
          if (!hasCurr) absentKeys.push('currency');
          else if (row.currency === null) nullKeys.push('currency');

          const hasParent = Object.prototype.hasOwnProperty.call(
            row,
            'parent_withdraw_id',
          );
          if (!hasParent) absentKeys.push('parent_withdraw_id');
          else if (row.parent_withdraw_id === null) {
            nullKeys.push('parent_withdraw_id');
          }

          const hasCreated = Object.prototype.hasOwnProperty.call(
            row,
            'createdAt',
          );
          const createdIsText = typeof row.createdAt === 'string';
          if (!hasCreated) absentKeys.push('created_at');
          else if (row.createdAt === null) nullKeys.push('created_at');

          const tot = encodeScalarNumber(
            row,
            'amount_total',
            nullKeys,
            absentKeys,
          );
          const net = encodeScalarNumber(
            row,
            'amount_net',
            nullKeys,
            absentKeys,
          );

          await poolOf().query(
            pgSql`INSERT INTO ${tbl('withdraws')} (
                id, user_id, status, method, conversion_id,
                amount_total, amount_total_raw,
                amount_net, amount_net_kind, amount_net_raw,
                percent_fee, currency, market, parent_withdraw_id,
                mycashback_voided_at,
                created_at, created_at_kind, created_at_raw,
                stored_absent_keys, stored_null_keys
              ) VALUES (
                ${id},
                ${toHexId(row.user_id, seq)},
                ${hasStatus && typeof row.status === 'string' ? row.status : 'unknown'},
                ${String(row.method ?? 'bank')},
                ${[] as number[]}::bigint[],
                ${tot.num},
                ${tot.raw}::jsonb,
                ${net.num},
                ${net.kind},
                ${net.raw}::jsonb,
                ${Number(row.percent_fee ?? 0)},
                ${hasCurr && typeof row.currency === 'string' ? row.currency : 'THB'},
                ${typeof row.market === 'string' ? row.market : null},
                ${hasParent && row.parent_withdraw_id !== null ? toHexId(row.parent_withdraw_id, seq) : null},
                ${row.mycashback_voided_at instanceof Date ? row.mycashback_voided_at.toISOString() : null}::timestamptz,
                ${hasCreated && row.createdAt instanceof Date ? row.createdAt.toISOString() : null}::timestamptz,
                ${createdIsText ? 'string' : hasCreated && row.createdAt instanceof Date ? 'date' : null},
                ${createdIsText ? JSON.stringify(row.createdAt) : null}::jsonb,
                ${absentKeys.length ? absentKeys : null}::text[],
                ${nullKeys.length ? nullKeys : null}::text[]
              )`.compile(),
          );
          break;
        }
        case 'conversions': {
          const absentKeys: string[] = [];
          const nullKeys: string[] = [];

          const hasOfferId = Object.prototype.hasOwnProperty.call(
            row,
            'offer_id',
          );
          if (!hasOfferId) absentKeys.push('offer_id');
          const hasMerchantId = Object.prototype.hasOwnProperty.call(
            row,
            'merchant_id',
          );
          if (!hasMerchantId) absentKeys.push('merchant_id');

          const hasUserId = Object.prototype.hasOwnProperty.call(
            row,
            'user_id',
          );
          if (!hasUserId) absentKeys.push('user_id');
          else if (row.user_id === null) nullKeys.push('user_id');

          const hasStatus = Object.prototype.hasOwnProperty.call(
            row,
            'conversion_status',
          );
          if (!hasStatus) absentKeys.push('conversion_status');
          else if (row.conversion_status === null) {
            nullKeys.push('conversion_status');
          }

          const hasCurr = Object.prototype.hasOwnProperty.call(row, 'currency');
          if (!hasCurr) absentKeys.push('currency');
          else if (row.currency === null) nullKeys.push('currency');

          const hasDt = Object.prototype.hasOwnProperty.call(
            row,
            'datetime_conversion',
          );
          const dtIsText = typeof row.datetime_conversion === 'string';
          if (!hasDt) absentKeys.push('datetime_conversion');
          else if (row.datetime_conversion === null) {
            nullKeys.push('datetime_conversion');
          }

          const hasCreated = Object.prototype.hasOwnProperty.call(
            row,
            'createdAt',
          );
          if (!hasCreated) absentKeys.push('created_at');
          else if (row.createdAt === null) nullKeys.push('created_at');

          const payout = encodeScalarNumber(
            row,
            'payout',
            nullKeys,
            absentKeys,
          );
          const sale = encodeScalarNumber(
            row,
            'sale_amount',
            nullKeys,
            absentKeys,
          );

          await poolOf().query(
            pgSql`INSERT INTO ${tbl('conversions')} (
                id, conversion_id, offer_id, merchant_id,
                source, provider_account, network_account,
                offer_name, market,
                user_id, user_id_kind, aff_sub1,
                conversion_status, currency,
                sale_amount, sale_amount_kind, sale_amount_raw,
                payout, payout_kind, payout_raw,
                quest_synthetic_reward,
                catalog_offer_id, catalog_offer_source, catalog_max_cap, attribution_source,
                terms_fee_percent, terms_max_cap,
                locked_cashback, locked_cashback_kind,
                upsize_window_matched, upsize_max_cap_snapshot,
                datetime_conversion, datetime_conversion_kind, datetime_conversion_raw,
                created_at, created_at_kind,
                stored_absent_keys, stored_null_keys
              ) VALUES (
                ${id},
                ${Number(row.conversion_id ?? 900_000 + seq)},
                ${hasOfferId && typeof row.offer_id === 'number' ? row.offer_id : 0},
                ${hasMerchantId && typeof row.merchant_id === 'number' ? row.merchant_id : 0},
                ${typeof row.source === 'string' ? row.source : null},
                ${typeof row.provider_account === 'string' ? row.provider_account : null},
                ${typeof row.network_account === 'string' ? row.network_account : null},
                ${String(row.offer_name ?? 'Synthetic Brand')},
                ${typeof row.market === 'string' ? row.market : null},
                ${hasUserId && row.user_id !== null ? toHexId(row.user_id, seq) : null},
                ${row.user_id instanceof Types.ObjectId ? 'objectid' : typeof row.user_id === 'string' ? 'string' : null},
                ${typeof row.aff_sub1 === 'string' ? row.aff_sub1 : null},
                ${hasStatus && typeof row.conversion_status === 'string' ? row.conversion_status : 'unknown'},
                ${hasCurr && typeof row.currency === 'string' ? row.currency : ''},
                ${sale.num},
                ${sale.kind},
                ${sale.raw}::jsonb,
                ${payout.num},
                ${payout.kind},
                ${payout.raw}::jsonb,
                ${typeof row.quest_synthetic_reward === 'boolean' ? row.quest_synthetic_reward : null},
                ${typeof row.catalog_offer_id === 'number' ? row.catalog_offer_id : null},
                ${typeof row.catalog_offer_source === 'string' ? row.catalog_offer_source : null},
                ${typeof row.catalog_max_cap === 'number' ? row.catalog_max_cap : null},
                ${typeof row.attribution_source === 'string' ? row.attribution_source : null},
                ${typeof row.terms_fee_percent === 'number' ? row.terms_fee_percent : null},
                ${typeof row.terms_max_cap === 'number' ? row.terms_max_cap : null},
                ${typeof row.locked_cashback === 'number' ? row.locked_cashback : null},
                ${typeof row.locked_cashback === 'number' ? 'number' : null},
                ${typeof row.upsize_window_matched === 'boolean' ? row.upsize_window_matched : null},
                ${typeof row.upsize_max_cap_snapshot === 'number' ? row.upsize_max_cap_snapshot : null},
                ${hasDt && !dtIsText && row.datetime_conversion instanceof Date ? row.datetime_conversion.toISOString() : new Date('2026-01-01T00:00:00.000Z').toISOString()}::timestamptz,
                ${dtIsText ? 'string' : hasDt && row.datetime_conversion instanceof Date ? 'date' : null},
                ${dtIsText ? JSON.stringify(row.datetime_conversion) : null}::jsonb,
                ${hasCreated && row.createdAt instanceof Date ? row.createdAt.toISOString() : null}::timestamptz,
                ${hasCreated && row.createdAt instanceof Date ? 'date' : null},
                ${absentKeys.length ? absentKeys : null}::text[],
                ${nullKeys.length ? nullKeys : null}::text[]
              )`.compile(),
          );
          break;
        }
      }
    };

    return {
      port: portOf,
      brokenPort: () => broken,
      reset,
      store: async (kind, ...rows) => {
        for (const row of rows) {
          await insertRow(kind, row);
        }
      },
    };
  };

  describeDashboardMoneyPortContract('PostgresDashboardMoneyAdapter', () =>
    harnessFor(
      () => pool,
      () => adapter,
    ),
  );

  describeZones(`under database TimeZone=${ZONE}`, () => {
    let tzPool: Pool;
    let tzAdapter: PostgresDashboardMoneyAdapter;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query<{ name: string }>(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = current.rows[0].name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      tzPool = server.newPool(4);
      tzAdapter = new PostgresDashboardMoneyAdapter(tzPool, schema);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      if (database) {
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      }
    });

    describeDashboardMoneyPortContract(
      `PostgresDashboardMoneyAdapter (${ZONE})`,
      () =>
        harnessFor(
          () => tzPool,
          () => tzAdapter,
        ),
    );
  });

  it('rejects on broken views rather than returning empty or zero', async () => {
    const window = {
      range: '30d' as const,
      current: {
        from: new Date('2026-11-10T05:00:00.000Z'),
        to: new Date('2026-11-20T05:00:00.000Z'),
      },
      prior: null,
    };
    await expect(brokenViewAdapter.walletFee()).rejects.toThrow();
    await expect(brokenViewAdapter.conversionTotals('all')).rejects.toThrow();
    await expect(
      brokenViewAdapter.conversionInsights(window, 'all'),
    ).rejects.toThrow();
    await expect(
      brokenViewAdapter.withdrawalsByStatus(new Date(), 'all'),
    ).rejects.toThrow();
    await expect(
      brokenViewAdapter.awaitingPayoutDetails('all'),
    ).rejects.toThrow();
    await expect(
      brokenViewAdapter.currencyShare(window, 'all', {
        system: 10,
        max_cap: 100,
      }),
    ).rejects.toThrow();
  });
});
