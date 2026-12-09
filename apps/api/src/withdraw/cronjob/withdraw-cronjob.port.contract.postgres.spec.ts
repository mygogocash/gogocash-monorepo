import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeWithdrawCronjobPortContract,
  type WithdrawCronjobContractHarness,
} from './withdraw-cronjob.port.contract';
import { PostgresWithdrawCronjobAdapter } from './withdraw-cronjob.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[withdraw-cronjob postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;

function toHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && /^[0-9a-f]{24}$/.test(value)) return value;
  return new Types.ObjectId().toHexString();
}

function createHarness(
  getPool: () => Pool,
  getSchema: () => string,
  getBrokenSchema: () => string,
): WithdrawCronjobContractHarness {
  let nextSyntheticId = 1000;
  return {
    port: () =>
      new PostgresWithdrawCronjobAdapter(getPool(), true, getSchema()),
    portWithoutClaims: () =>
      new PostgresWithdrawCronjobAdapter(getPool(), false, getSchema()),
    brokenPort: () =>
      new PostgresWithdrawCronjobAdapter(getPool(), true, getBrokenSchema()),
    isStoreDownError: (error) => error instanceof Error,
    async reset() {
      nextSyntheticId = 1000;
      await getPool().query(
        `TRUNCATE TABLE "${getSchema()}".conversions, "${getSchema()}".mission_orders RESTART IDENTITY CASCADE`,
      );
    },
    async storeConversions(rows: Row[]) {
      const pool = getPool();
      const schema = getSchema();
      for (const c of rows) {
        const absentKeys: string[] = [];
        const nullKeys: string[] = [];
        for (const f of [
          'conversion_id',
          'conversion_status',
          'updatedAt',
          'source',
          'datetime_conversion',
          'partner_approved_at',
          'partner_paid_at',
          'partner_status',
          'offer_name',
          'quest_synthetic_reward',
          'partner_reversal_open_at',
        ]) {
          if (!(f in c)) absentKeys.push(f);
          else if (c[f] === null) nullKeys.push(f);
        }

        const idHex = toHex(c._id);
        const sourceKind = !('source' in c)
          ? 'absent'
          : c.source === null
            ? 'null'
            : 'string';

        let dtIso = '1970-01-01T00:00:00.000Z';
        let dtKind: string | null = null;
        let dtRaw: unknown = null;
        if (c.datetime_conversion instanceof Date) {
          dtIso = c.datetime_conversion.toISOString();
        } else if (
          c.datetime_conversion !== undefined &&
          c.datetime_conversion !== null
        ) {
          dtKind = 'raw';
          dtRaw = c.datetime_conversion;
        }

        const statusVal =
          'conversion_status' in c && typeof c.conversion_status === 'string'
            ? c.conversion_status
            : '__absent__';

        await pool.query(
          `INSERT INTO "${schema}".conversions (
             id, id_kind, conversion_id, conversion_status, updated_at,
             source, source_kind, datetime_conversion, datetime_conversion_kind, datetime_conversion_raw,
             partner_approved_at, partner_paid_at, partner_status,
             offer_name, offer_id, merchant_id, currency, sale_amount, payout,
             quest_synthetic_reward, partner_reversal_open_at, flag_reason, user_id,
             stored_absent_keys, stored_null_keys
           ) VALUES (
             $1, $2, $3, $4, $5::timestamptz,
             $6, $7, $8::timestamptz, $9, $10::jsonb,
             $11::timestamptz, $12::timestamptz, $13,
             $14, $15, $16, $17, $18::numeric, $19::numeric,
             $20, $21::timestamptz, $22, $23,
             $24::text[], $25::text[]
           )`,
          [
            idHex,
            'objectid',
            typeof c.conversion_id === 'number'
              ? c.conversion_id
              : -nextSyntheticId++,
            statusVal,
            c.updatedAt instanceof Date ? c.updatedAt.toISOString() : null,
            typeof c.source === 'string' ? c.source : null,
            sourceKind,
            dtIso,
            dtKind,
            dtRaw !== null ? JSON.stringify(dtRaw) : null,
            c.partner_approved_at instanceof Date
              ? c.partner_approved_at.toISOString()
              : null,
            c.partner_paid_at instanceof Date
              ? c.partner_paid_at.toISOString()
              : null,
            typeof c.partner_status === 'string' ? c.partner_status : null,
            typeof c.offer_name === 'string' ? c.offer_name : 'Synthetic Shop',
            0,
            0,
            'THB',
            '0',
            typeof c.payout === 'number' ? String(c.payout) : '0',
            typeof c.quest_synthetic_reward === 'boolean'
              ? c.quest_synthetic_reward
              : null,
            c.partner_reversal_open_at instanceof Date
              ? c.partner_reversal_open_at.toISOString()
              : null,
            typeof c.flag_reason === 'string' ? c.flag_reason : null,
            c.user_id instanceof Types.ObjectId
              ? c.user_id.toHexString()
              : typeof c.user_id === 'string' &&
                  /^[0-9a-f]{24}$/.test(c.user_id)
                ? c.user_id
                : null,
            absentKeys.length > 0 ? absentKeys : null,
            nullKeys.length > 0 ? nullKeys : null,
          ],
        );
      }
    },
    async storeClaims(rows: Row[]) {
      const pool = getPool();
      const schema = getSchema();
      for (const m of rows) {
        let purchaseDateIso: string | null = null;
        let purchaseDateKind: string | null = null;
        let purchaseDateRaw: string | null = null;
        if (m.purchase_date instanceof Date) {
          purchaseDateIso = m.purchase_date.toISOString();
          purchaseDateKind = 'date';
        } else if (m.purchase_date === null) {
          purchaseDateKind = 'null';
        }

        await pool.query(
          `INSERT INTO "${schema}".mission_orders (
             id, status, purchase_date, purchase_date_kind, purchase_date_raw, purchase_date_legacy
           ) VALUES ($1, $2, $3::timestamptz, $4, $5::jsonb, $6)`,
          [
            toHex(m._id),
            typeof m.status === 'string' ? m.status : null,
            purchaseDateIso,
            purchaseDateKind,
            purchaseDateRaw,
            typeof m.purchaseDate === 'string' ? m.purchaseDate : null,
          ],
        );
      }
    },
  };
}

async function createBrokenViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${brokenSchema}"`);
  for (const tbl of ['conversions', 'mission_orders']) {
    await pool.query(
      `CREATE OR REPLACE VIEW "${brokenSchema}".${tbl} AS
       SELECT * FROM "${schema}".${tbl} WHERE 1 / 0 = 0
       WITH LOCAL CHECK OPTION`,
    );
  }
}

describePostgres('PostgresWithdrawCronjobAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('wcrj');
    brokenSchema = await server.createSchema('wcrjbroken');
    pool = server.newPool(6);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, schema, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeWithdrawCronjobPortContract('PostgreSQL 19', () =>
    createHarness(
      () => pool,
      () => schema,
      () => brokenSchema,
    ),
  );

  describeZones(`TimeZone ${ZONE}`, () => {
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
      zonePool = server.newPool(6);
      const { rows } = await zonePool.query<{ TimeZone: string }>(
        'SHOW TimeZone',
      );
      expect(rows[0]?.TimeZone).toBe(ZONE);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeWithdrawCronjobPortContract(`PostgreSQL 19 (${ZONE})`, () =>
      createHarness(
        () => zonePool,
        () => schema,
        () => brokenSchema,
      ),
    );
  });
});
