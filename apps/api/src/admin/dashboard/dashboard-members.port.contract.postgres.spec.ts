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
  describeDashboardMembersPortContract,
  type DashboardMembersContractHarness,
} from './dashboard-members.port.contract';
import { PostgresDashboardMembersAdapter } from './dashboard-members.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[dashboard-members postgres spec] skipped: ${skipReason}`);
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

describePostgres('PostgresDashboardMembersAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  let adapter: PostgresDashboardMembersAdapter;
  let broken: PostgresDashboardMembersAdapter;
  let syntheticSeq = 0;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('dashmembers');
    brokenSchema = await server.createSchema('dashmembersbroken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    for (const viewSql of [
      `CREATE VIEW "${brokenSchema}".users AS SELECT NULL::text AS id, NULL::text AS market, NULL::text AS provider, NULL::text AS country, NULL::text AS country_kind, NULL::boolean AS disabled, NULL::text AS disabled_kind, NULL::timestamptz AS created_at, NULL::text AS created_at_kind WHERE (1 / 0) = 0`,
      `CREATE VIEW "${brokenSchema}".user_mycashbacks AS SELECT NULL::text AS id, NULL::timestamptz AS created_at, NULL::text AS created_at_kind WHERE (1 / 0) = 0`,
      `CREATE VIEW "${brokenSchema}".deeplinks AS SELECT NULL::text AS user_id, NULL::text AS user_id_kind, NULL::timestamptz AS created_at, NULL::timestamptz[] AS click_date, NULL::text AS click_date_kind WHERE (1 / 0) = 0`,
      `CREATE VIEW "${brokenSchema}".conversions AS SELECT NULL::text AS user_id, NULL::text AS user_id_kind, NULL::timestamptz AS datetime_conversion, NULL::text AS datetime_conversion_kind, NULL::boolean AS quest_synthetic_reward, NULL::text AS offer_name WHERE (1 / 0) = 0`,
      `CREATE VIEW "${brokenSchema}".points AS SELECT NULL::text AS user_id, NULL::timestamptz AS created_at, NULL::text AS created_at_kind WHERE (1 / 0) = 0`,
      `CREATE VIEW "${brokenSchema}".withdraws AS SELECT NULL::text AS user_id, NULL::text AS user_id_kind, NULL::jsonb AS user_id_raw, NULL::timestamptz AS created_at, NULL::text AS created_at_kind WHERE (1 / 0) = 0`,
    ]) {
      await pool.query(viewSql);
    }
    adapter = new PostgresDashboardMembersAdapter(pool, schema);
    broken = new PostgresDashboardMembersAdapter(
      createBrokenPool(),
      brokenSchema,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  const synthHex = () => syntheticSeq.toString(16).padStart(24, '0');
  const idToHex = (value: unknown): string =>
    value instanceof Types.ObjectId
      ? value.toHexString()
      : typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)
        ? value.toLowerCase()
        : synthHex();

  const parseDateCol = (value: unknown) => {
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
      return {
        ts: value.toISOString(),
        kind: 'date',
        raw: null as string | null,
      };
    }
    if (value === null) {
      return { ts: null, kind: 'null', raw: null as string | null };
    }
    if (typeof value === 'string') {
      return { ts: null, kind: 'text', raw: JSON.stringify(value) };
    }
    return {
      ts: null,
      kind: null as string | null,
      raw: null as string | null,
    };
  };

  const harnessFor = (
    getPool: () => Pool,
    getAdapter: () => PostgresDashboardMembersAdapter,
  ): DashboardMembersContractHarness => {
    const usersTable = () => pgTable('users', schema);
    const mcbTable = () => pgTable('user_mycashbacks', schema);
    const deeplinksTable = () => pgTable('deeplinks', schema);
    const conversionsTable = () => pgTable('conversions', schema);
    const pointsTable = () => pgTable('points', schema);
    const withdrawsTable = () => pgTable('withdraws', schema);

    return {
      supportsNonHexDeeplinkUserId: false,
      port: () => getAdapter(),
      brokenPort: () => broken,
      reset: async () => {
        syntheticSeq = 0;
        await getPool().query(
          `TRUNCATE TABLE "${schema}".users, "${schema}".user_mycashbacks, "${schema}".deeplinks, "${schema}".conversions, "${schema}".points, "${schema}".withdraws CASCADE`,
        );
      },
      store: async (kind, ...rows) => {
        for (const row of rows) {
          syntheticSeq += 1;
          const id = row._id ? idToHex(row._id) : synthHex();
          if (kind === 'users') {
            const dt = parseDateCol(row.createdAt);
            const countryKind =
              row.country === null
                ? 'null'
                : row.country !== undefined
                  ? 'string'
                  : null;
            const countryVal =
              typeof row.country === 'string' ? row.country : null;
            const providerVal =
              row.provider !== undefined && row.provider !== null
                ? String(row.provider)
                : null;
            await getPool().query(
              pgSql`INSERT INTO ${usersTable()} (
                id, id_firebase, email, username, market, provider,
                country, country_kind, disabled, created_at, created_at_kind, created_at_raw
              ) VALUES (
                ${id},
                ${(row.id_firebase as string | undefined) ?? `fb-${syntheticSeq}`},
                ${(row.email as string | undefined) ?? null},
                ${(row.username as string | undefined) ?? null},
                ${(row.market as string | null | undefined) ?? null},
                ${providerVal},
                ${countryVal},
                ${countryKind},
                ${typeof row.disabled === 'boolean' ? row.disabled : null},
                ${dt.ts}::timestamptz,
                ${dt.kind},
                ${dt.raw}::jsonb
              )`.compile(),
            );
          } else if (kind === 'myCashback') {
            const dt = parseDateCol(row.createdAt);
            await getPool().query(
              pgSql`INSERT INTO ${mcbTable()} (
                id, buyer_id, balance_stored, banned_stored,
                created_at, created_at_kind, created_at_raw
              ) VALUES (
                ${id},
                ${(row.buyerId as string | undefined) ?? `buyer-${syntheticSeq}`},
                ${false},
                ${false},
                ${dt.ts}::timestamptz,
                ${dt.kind},
                ${dt.raw}::jsonb
              )`.compile(),
            );
          } else if (kind === 'deeplinks') {
            const dt = parseDateCol(row.createdAt);
            const clicks = Array.isArray(row.click_date)
              ? (row.click_date as Date[]).map((d) => d.toISOString())
              : [];
            const userIdIsObj = row.user_id instanceof Types.ObjectId;
            await getPool().query(
              pgSql`INSERT INTO ${deeplinksTable()} (
                id, user_id, user_id_kind, click_date, click_date_kind, created_at
              ) VALUES (
                ${id},
                ${userIdIsObj ? (row.user_id as Types.ObjectId).toHexString() : null},
                ${userIdIsObj ? 'objectid' : 'null'},
                ${clicks}::timestamptz[],
                ${'array'},
                ${dt.ts}::timestamptz
              )`.compile(),
            );
          } else if (kind === 'conversions') {
            const dt = parseDateCol(row.datetime_conversion);
            const userIdIsObj = row.user_id instanceof Types.ObjectId;
            await getPool().query(
              pgSql`INSERT INTO ${conversionsTable()} (
                id, conversion_id, offer_id, offer_name, merchant_id,
                user_id, user_id_kind, user_id_raw,
                conversion_status, datetime_conversion, datetime_conversion_kind, datetime_conversion_raw,
                currency, sale_amount, payout, quest_synthetic_reward
              ) VALUES (
                ${id},
                ${syntheticSeq},
                ${1},
                ${(row.offer_name as string | undefined) ?? 'Synthetic Shop'},
                ${1},
                ${userIdIsObj ? (row.user_id as Types.ObjectId).toHexString() : null},
                ${userIdIsObj ? 'objectid' : typeof row.user_id === 'string' ? 'string' : 'null'},
                ${!userIdIsObj && typeof row.user_id === 'string' ? JSON.stringify(row.user_id) : null}::jsonb,
                ${'approved'},
                ${dt.ts ?? new Date(0).toISOString()}::timestamptz,
                ${dt.kind},
                ${dt.raw}::jsonb,
                ${'THB'},
                ${0},
                ${Number(row.payout ?? 10)},
                ${typeof row.quest_synthetic_reward === 'boolean' ? row.quest_synthetic_reward : null}
              )`.compile(),
            );
          } else if (kind === 'points') {
            const dt = parseDateCol(row.createdAt);
            const userIdIsObj = row.user_id instanceof Types.ObjectId;
            await getPool().query(
              pgSql`INSERT INTO ${pointsTable()} (
                id, user_id, user_id_kind, point, type, action,
                created_at, created_at_kind, created_at_raw
              ) VALUES (
                ${id},
                ${userIdIsObj ? (row.user_id as Types.ObjectId).toHexString() : String(row.user_id)},
                ${userIdIsObj ? 'objectid' : 'string'},
                ${1},
                ${'add'},
                ${'checkin'},
                ${dt.ts}::timestamptz,
                ${dt.kind},
                ${dt.raw}::jsonb
              )`.compile(),
            );
          } else if (kind === 'withdraws') {
            const dt = parseDateCol(row.createdAt);
            const userIdIsObj = row.user_id instanceof Types.ObjectId;
            await getPool().query(
              pgSql`INSERT INTO ${withdrawsTable()} (
                id, amount_total, amount_net, percent_fee, status, method,
                user_id, user_id_kind, user_id_raw, conversion_id, currency,
                created_at, created_at_kind, created_at_raw
              ) VALUES (
                ${id},
                ${100},
                ${97},
                ${3},
                ${'paid'},
                ${'bank'},
                ${userIdIsObj ? (row.user_id as Types.ObjectId).toHexString() : '000000000000000000000000'},
                ${userIdIsObj ? 'objectid' : 'string'},
                ${!userIdIsObj && typeof row.user_id === 'string' ? JSON.stringify(row.user_id) : null}::jsonb,
                ${[] as number[]},
                ${'THB'},
                ${dt.ts}::timestamptz,
                ${dt.kind},
                ${dt.raw}::jsonb
              )`.compile(),
            );
          }
        }
      },
    };
  };

  describeDashboardMembersPortContract('postgresql', () =>
    harnessFor(
      () => pool,
      () => adapter,
    ),
  );

  describeZones(`TZ=${ZONE}`, () => {
    const savedTz = process.env.TZ;
    let tzPool: Pool;
    let tzAdapter: PostgresDashboardMembersAdapter;

    beforeAll(() => {
      process.env.TZ = ZONE;
      tzPool = server.newPool(2);
      tzAdapter = new PostgresDashboardMembersAdapter(tzPool, schema);
    });

    afterAll(async () => {
      if (savedTz === undefined) delete process.env.TZ;
      else process.env.TZ = savedTz;
      await tzPool?.end();
    });

    describeDashboardMembersPortContract(`postgresql (${ZONE})`, () =>
      harnessFor(
        () => tzPool,
        () => tzAdapter,
      ),
    );
  });

  it('rejects on broken views rather than returning zero or empty lists', async () => {
    const brokenViewAdapter = new PostgresDashboardMembersAdapter(
      pool,
      brokenSchema,
    );
    await expect(brokenViewAdapter.countMembers('all')).rejects.toThrow();
    await expect(brokenViewAdapter.countMyCashbackAccounts()).rejects.toThrow();
    await expect(
      brokenViewAdapter.memberMix({ from: new Date(0), to: new Date() }, 'all'),
    ).rejects.toThrow();
  });
});
