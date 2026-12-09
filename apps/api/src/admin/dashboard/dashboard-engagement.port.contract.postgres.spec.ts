import { Types, mongo } from 'mongoose';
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
  describeDashboardEngagementPortContract,
  type DashboardEngagementContractHarness,
} from './dashboard-engagement.port.contract';
import { PostgresDashboardEngagementAdapter } from './dashboard-engagement.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[dashboard-engagement postgres spec] skipped: ${skipReason}`);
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

describePostgres('PostgresDashboardEngagementAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  let adapter: PostgresDashboardEngagementAdapter;
  let broken: PostgresDashboardEngagementAdapter;
  let syntheticSeq = 0;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('dashengage');
    brokenSchema = await server.createSchema('dashengagebroken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    for (const viewSql of [
      `CREATE VIEW "${brokenSchema}".quests AS SELECT NULL::text AS id, NULL::timestamptz AS start_date, NULL::text AS start_date_kind, NULL::timestamptz AS end_date, NULL::text AS end_date_kind WHERE (1 / 0) = 0`,
      `CREATE VIEW "${brokenSchema}".deeplinks AS SELECT NULL::text AS id, NULL::text AS user_id, NULL::text AS user_id_kind, NULL::text AS source, NULL::text AS source_kind, NULL::bigint AS offer_id, NULL::text AS offer_id_kind, NULL::text AS offer_id_text, NULL::bigint AS merchant_id, NULL::timestamptz[] AS click_date, NULL::text AS click_date_kind WHERE (1 / 0) = 0`,
      `CREATE VIEW "${brokenSchema}".offers AS SELECT NULL::text AS id, NULL::bigint AS offer_id, NULL::text AS offer_id_kind, NULL::text AS source, NULL::text AS source_kind, NULL::text AS offer_name, NULL::text AS offer_name_display, NULL::boolean AS disabled, NULL::text AS status, NULL::text AS partner_availability, NULL::boolean AS cashback_allowed, NULL::text AS banner, NULL::text AS banner_mobile, NULL::text AS logo, NULL::text AS logo_desktop, NULL::text AS logo_mobile, NULL::text AS logo_circle, NULL::text AS tracking_link, NULL::numeric AS commission_store, NULL::text AS commission_store_kind, NULL::text[] AS merchant_domains, NULL::text AS categories, NULL::text[] AS stored_null_keys WHERE (1 / 0) = 0`,
      `CREATE VIEW "${brokenSchema}".favorite_offers AS SELECT NULL::text AS id, NULL::text AS offer_id, NULL::text AS offer_id_kind, NULL::boolean AS offer_id_present, NULL::timestamptz AS created_at, NULL::text AS created_at_kind WHERE (1 / 0) = 0`,
      `CREATE VIEW "${brokenSchema}".points AS SELECT NULL::text AS id, NULL::text AS user_id, NULL::text AS user_id_kind, NULL::text[] AS stored_null_keys, NULL::double precision AS point, NULL::text AS point_kind, NULL::jsonb AS point_raw, NULL::text AS type, NULL::jsonb AS type_raw, NULL::text AS action, NULL::timestamptz AS created_at, NULL::text AS created_at_kind WHERE (1 / 0) = 0`,
    ]) {
      await pool.query(viewSql);
    }
    adapter = new PostgresDashboardEngagementAdapter(pool, schema);
    broken = new PostgresDashboardEngagementAdapter(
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
    getAdapter: () => PostgresDashboardEngagementAdapter,
  ): DashboardEngagementContractHarness => {
    const questsTable = () => pgTable('quests', schema);
    const deeplinksTable = () => pgTable('deeplinks', schema);
    const offersTable = () => pgTable('offers', schema);
    const favOffersTable = () => pgTable('favorite_offers', schema);
    const pointsTable = () => pgTable('points', schema);

    return {
      supportsNullOrMissingPointsUserId: false,
      port: () => getAdapter(),
      brokenPort: () => broken,
      reset: async () => {
        syntheticSeq = 0;
        await getPool().query(
          `TRUNCATE TABLE "${schema}".quests, "${schema}".deeplinks, "${schema}".offers, "${schema}".favorite_offers, "${schema}".points CASCADE`,
        );
      },
      store: async (kind, ...rows) => {
        for (const row of rows) {
          syntheticSeq += 1;
          const id = row._id ? idToHex(row._id) : synthHex();
          if (kind === 'quests') {
            const s = parseDateCol(row.start_date);
            const e = parseDateCol(row.end_date);
            await getPool().query(
              pgSql`INSERT INTO ${questsTable()} (
                  id, title, start_date, start_date_kind, start_date_raw,
                  end_date, end_date_kind, end_date_raw
                ) VALUES (
                  ${id},
                  ${(row.title as string | undefined) ?? `Quest ${syntheticSeq}`},
                  ${s.ts}::timestamptz,
                  ${s.kind},
                  ${s.raw}::jsonb,
                  ${e.ts}::timestamptz,
                  ${e.kind},
                  ${e.raw}::jsonb
                )`.compile(),
            );
          } else if (kind === 'deeplinks') {
            const isClickArray = Array.isArray(row.click_date);
            const clickArray = isClickArray
              ? (row.click_date as Date[]).map((d) => d.toISOString())
              : null;
            const clickKind = isClickArray
              ? 'array'
              : row.click_date === null
                ? 'null'
                : row.click_date instanceof Date
                  ? 'date'
                  : typeof row.click_date === 'string'
                    ? 'text'
                    : null;
            const clickScalar =
              row.click_date instanceof Date
                ? row.click_date.toISOString()
                : typeof row.click_date === 'string'
                  ? row.click_date
                  : null;

            const srcKind =
              row.source === null
                ? 'null'
                : typeof row.source === 'string'
                  ? 'string'
                  : null;
            const srcVal = typeof row.source === 'string' ? row.source : null;

            const userIdIsObj = row.user_id instanceof Types.ObjectId;
            const userIdKind = userIdIsObj
              ? 'objectid'
              : typeof row.user_id === 'string'
                ? 'string'
                : row.user_id === null
                  ? 'null'
                  : null;
            const userIdVal = userIdIsObj
              ? (row.user_id as Types.ObjectId).toHexString()
              : typeof row.user_id === 'string'
                ? row.user_id.toLowerCase()
                : null;

            await getPool().query(
              pgSql`INSERT INTO ${deeplinksTable()} (
                  id, source, source_kind, offer_id, offer_id_kind, merchant_id,
                  user_id, user_id_kind, click_date, click_date_kind, click_date_scalar
                ) VALUES (
                  ${id},
                  ${srcVal},
                  ${srcKind},
                  ${typeof row.offer_id === 'number' ? row.offer_id : null},
                  ${typeof row.offer_id === 'number' ? 'number' : null},
                  ${typeof row.merchant_id === 'number' ? row.merchant_id : null},
                  ${userIdVal},
                  ${userIdKind},
                  ${clickArray}::timestamptz[],
                  ${clickKind},
                  ${clickScalar}
                )`.compile(),
            );
          } else if (kind === 'offers') {
            const nullKeys: string[] = [];
            for (const k of [
              'logo_desktop',
              'logo_mobile',
              'logo_circle',
              'logo',
              'banner',
              'banner_mobile',
            ]) {
              if (k in row && row[k] === null) nullKeys.push(k);
            }

            const commVal = row.commission_store;
            let commNum: string | null = null;
            let commKind: string | null = null;
            let commRaw: string | null = null;
            if (typeof commVal === 'number') {
              commNum = String(commVal);
              commKind = Number.isInteger(commVal) ? 'int' : 'double';
            } else if (commVal instanceof mongo.Long) {
              commNum = commVal.toString();
              commKind = 'long';
            } else if (commVal instanceof Types.Decimal128) {
              commNum = commVal.toString();
              commKind = 'decimal';
            } else if (typeof commVal === 'string') {
              commKind = 'string';
              commRaw = JSON.stringify(commVal);
            } else if (commVal === null) {
              commKind = 'null';
            }

            const domains = Array.isArray(row.merchant_domains)
              ? (row.merchant_domains as unknown[]).map((d) =>
                  typeof d === 'string' ? d : '',
                )
              : null;

            const srcVal = typeof row.source === 'string' ? row.source : null;
            const srcKind =
              row.source === null
                ? 'null'
                : typeof row.source === 'string'
                  ? 'string'
                  : null;

            const hasOfferId = typeof row.offer_id === 'number';
            await getPool().query(
              pgSql`INSERT INTO ${offersTable()} (
                  id, offer_id, offer_id_kind, source, source_kind,
                  offer_name, offer_name_display,
                  disabled, disabled_text, status, partner_availability, cashback_allowed,
                  banner, banner_mobile, logo, logo_desktop, logo_mobile, logo_circle,
                  tracking_link, commission_store, commission_store_kind, commission_store_raw,
                  merchant_domains, categories, stored_null_keys
                ) VALUES (
                  ${id},
                  ${hasOfferId ? (row.offer_id as number) : syntheticSeq + 100000},
                  ${hasOfferId ? 'number' : null},
                  ${srcVal},
                  ${srcKind},
                  ${(row.offer_name as string | undefined) ?? null},
                  ${(row.offer_name_display as string | null | undefined) ?? null},
                  ${typeof row.disabled === 'boolean' ? row.disabled : null},
                  ${typeof row.disabled === 'string' ? row.disabled : null},
                  ${(row.status as string | undefined) ?? null},
                  ${(row.partner_availability as string | undefined) ?? null},
                  ${typeof row.cashback_allowed === 'boolean' ? row.cashback_allowed : null},
                  ${(row.banner as string | null | undefined) ?? null},
                  ${(row.banner_mobile as string | null | undefined) ?? null},
                  ${(row.logo as string | null | undefined) ?? null},
                  ${(row.logo_desktop as string | null | undefined) ?? null},
                  ${(row.logo_mobile as string | null | undefined) ?? null},
                  ${(row.logo_circle as string | null | undefined) ?? null},
                  ${(row.tracking_link as string | null | undefined) ?? null},
                  ${commNum}::numeric,
                  ${commKind},
                  ${commRaw}::jsonb,
                  ${domains}::text[],
                  ${(row.categories as string | null | undefined) ?? null},
                  ${nullKeys.length ? nullKeys : null}
                )`.compile(),
            );
          } else if (kind === 'favoriteOffers') {
            const dt = parseDateCol(row.createdAt);
            const offerPresent = 'offer_id' in row;
            const offerIsObj = row.offer_id instanceof Types.ObjectId;
            const offerIdVal = offerIsObj
              ? (row.offer_id as Types.ObjectId).toHexString()
              : typeof row.offer_id === 'string'
                ? row.offer_id
                : null;
            const offerKind = !offerPresent
              ? null
              : offerIsObj
                ? 'objectid'
                : typeof row.offer_id === 'string'
                  ? 'string'
                  : row.offer_id === null
                    ? 'null'
                    : null;

            await getPool().query(
              pgSql`INSERT INTO ${favOffersTable()} (
                  id, offer_id, offer_id_present, offer_id_kind, user_id,
                  created_at, created_at_kind, created_at_raw
                ) VALUES (
                  ${id},
                  ${offerIdVal},
                  ${offerPresent},
                  ${offerKind},
                  ${idToHex(row.user_id)},
                  ${dt.ts}::timestamptz,
                  ${dt.kind},
                  ${dt.raw}::jsonb
                )`.compile(),
            );
          } else if (kind === 'points') {
            const dt = parseDateCol(row.createdAt);
            const userIdIsObj = row.user_id instanceof Types.ObjectId;
            const userIdVal = userIdIsObj
              ? (row.user_id as Types.ObjectId).toHexString()
              : String(row.user_id);
            const userIdKind = userIdIsObj ? 'objectid' : 'string';

            const ptVal = row.point;
            let ptNum = 0;
            let ptKind: string | null = 'number';
            let ptRaw: string | null = null;
            if (typeof ptVal === 'number') {
              ptNum = ptVal;
              ptKind = 'number';
            } else if (ptVal instanceof Types.Decimal128) {
              ptNum = Number(ptVal.toString());
              ptKind = 'decimal';
            } else if (ptVal instanceof mongo.Long) {
              ptNum = ptVal.toNumber();
              ptKind = 'long';
            } else if (typeof ptVal === 'boolean') {
              ptKind = 'boolean';
              ptRaw = JSON.stringify(ptVal);
            } else if (typeof ptVal === 'string') {
              ptKind = 'string';
              ptRaw = JSON.stringify(ptVal);
            } else if (ptVal instanceof Date) {
              ptKind = 'date';
              ptRaw = JSON.stringify(ptVal.toISOString());
            } else {
              ptKind = ptVal === null ? 'null' : 'other';
            }

            const hasType = typeof row.type === 'string' && row.type.length > 0;
            const typeVal = hasType ? (row.type as string) : '__absent__';
            const typeRaw = hasType
              ? null
              : JSON.stringify(row.type === null ? null : 'missing');

            const hasAction =
              typeof row.action === 'string' && row.action.length > 0;
            const actionVal = hasAction ? (row.action as string) : '__absent__';

            await getPool().query(
              pgSql`INSERT INTO ${pointsTable()} (
                  id, user_id, user_id_kind, point, point_kind, point_raw,
                  type, type_raw, action, created_at, created_at_kind, created_at_raw
                ) VALUES (
                  ${id},
                  ${userIdVal},
                  ${userIdKind},
                  ${ptNum},
                  ${ptKind},
                  ${ptRaw}::jsonb,
                  ${typeVal},
                  ${typeRaw}::jsonb,
                  ${actionVal},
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

  describeDashboardEngagementPortContract('postgresql', () =>
    harnessFor(
      () => pool,
      () => adapter,
    ),
  );

  describeZones(`TZ=${ZONE}`, () => {
    const savedTz = process.env.TZ;
    let tzPool: Pool;
    let tzAdapter: PostgresDashboardEngagementAdapter;

    beforeAll(() => {
      process.env.TZ = ZONE;
      tzPool = server.newPool(2);
      tzAdapter = new PostgresDashboardEngagementAdapter(tzPool, schema);
    });

    afterAll(async () => {
      if (savedTz === undefined) delete process.env.TZ;
      else process.env.TZ = savedTz;
      await tzPool?.end();
    });

    describeDashboardEngagementPortContract(`postgresql (${ZONE})`, () =>
      harnessFor(
        () => tzPool,
        () => tzAdapter,
      ),
    );
  });

  it('rejects on broken views rather than returning zero or empty', async () => {
    const brokenViewAdapter = new PostgresDashboardEngagementAdapter(
      pool,
      brokenSchema,
    );
    await expect(
      brokenViewAdapter.questCounts(new Date(), {
        from: new Date(0),
        to: new Date(),
      }),
    ).rejects.toThrow();
    await expect(
      brokenViewAdapter.clickInsights({
        from: new Date(0),
        to: new Date(),
      }),
    ).rejects.toThrow();
    await expect(brokenViewAdapter.catalogueHealth()).rejects.toThrow();
    await expect(
      brokenViewAdapter.topFavourites({
        from: new Date(0),
        to: new Date(),
      }),
    ).rejects.toThrow();
    await expect(
      brokenViewAdapter.rewardInsights({
        from: new Date(0),
        to: new Date(),
      }),
    ).rejects.toThrow();
  });
});
