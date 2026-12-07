import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { PostgresPartnerArchiveReadAdapter } from './partner-archive-read.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[partner-archive-read postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function registerPartnerArchiveReadSpecs(
  getPool: () => Pool,
  getSchema: () => string,
) {
  let pool: Pool;
  let schema: string;
  let adapter: PostgresPartnerArchiveReadAdapter;

  beforeAll(() => {
    pool = getPool();
    schema = getSchema();
    adapter = new PostgresPartnerArchiveReadAdapter(pool, schema);
  });

  beforeEach(async () => {
    await pool.query(
      `TRUNCATE TABLE ${schema}.conversions, ${schema}.tracking_taps, ${schema}.mission_orders RESTART IDENTITY CASCADE`,
    );
  });

  it('reads conversions, tracking taps, and mission-order claims (both Date and legacy text dates) strictly within the UTC month bounds', async () => {
    const memberId = new Types.ObjectId().toHexString();
    const convInId = new Types.ObjectId(
      '650000000000000000000001',
    ).toHexString();
    const convOutId = new Types.ObjectId(
      '650000000000000000000002',
    ).toHexString();
    const tapInId = new Types.ObjectId(
      '650000000000000000000003',
    ).toHexString();
    const tapOutId = new Types.ObjectId(
      '650000000000000000000004',
    ).toHexString();
    const claimDateId = new Types.ObjectId(
      '650000000000000000000005',
    ).toHexString();
    const claimLegacyId = new Types.ObjectId(
      '650000000000000000000006',
    ).toHexString();
    const claimOutId = new Types.ObjectId(
      '650000000000000000000007',
    ).toHexString();

    await pool.query(
      `INSERT INTO ${schema}.conversions (
         id, user_id, conversion_status, source, datetime_conversion,
         conversion_id, offer_id, offer_name, merchant_id, currency, sale_amount, payout
       ) VALUES
       ($1, $3, 'pending', NULL, '2026-02-15T10:00:00.000Z', 101, 202, 'Shop A', 301, 'THB', '150.25', '12.50'),
       ($2, $3, 'approved', 'accesstrade', '2026-03-01T00:00:00.000Z', 102, 203, 'Shop B', 302, 'THB', '200.00', '20.00')`,
      [convInId, convOutId, memberId],
    );

    await pool.query(
      `INSERT INTO ${schema}.tracking_taps (id, user_id, partner, result, occurred_at) VALUES
       ($1, $3, 'involve', 'success', '2026-02-01T00:00:00.000Z'),
       ($2, $3, 'involve', 'success', '2026-01-31T23:59:59.999Z')`,
      [tapInId, tapOutId, memberId],
    );

    await pool.query(
      `INSERT INTO ${schema}.mission_orders (id, user_id, user_id_kind, status, purchase_date, purchase_date_kind, purchase_date_legacy) VALUES
       ($1, $4, 'objectid', 'pending', '2026-02-28T23:59:59.000Z', 'date', NULL),
       ($2, $4, 'objectid', 'approved', NULL, 'null', '2026-02-10'),
       ($3, $4, 'objectid', 'rejected', NULL, 'null', '2026-03-01')`,
      [claimDateId, claimLegacyId, claimOutId, memberId],
    );

    const res = await adapter.readMonth('2026-02');
    expect(res.tooMany).toEqual([]);
    expect(res.found).toEqual({ conversions: 1, taps: 1, claims: 2 });
    expect(res.rows).toEqual([
      {
        kind: 'conversion',
        month: '2026-02',
        record_id: convInId,
        member_id: memberId,
        status: 'pending',
        partner: 'involve',
        occurred_at: '2026-02-15T10:00:00.000Z',
        conversion_id: 101,
        offer_id: 202,
        currency: 'THB',
        sale_amount: 150.25,
        payout: 12.5,
      },
      {
        kind: 'tracking_tap',
        month: '2026-02',
        record_id: tapInId,
        member_id: memberId,
        status: 'success',
        partner: 'involve',
        occurred_at: '2026-02-01T00:00:00.000Z',
      },
      {
        kind: 'claim',
        month: '2026-02',
        record_id: claimDateId,
        member_id: memberId,
        status: 'pending',
        partner: null,
        occurred_at: '2026-02-28T23:59:59.000Z',
      },
      {
        kind: 'claim',
        month: '2026-02',
        record_id: claimLegacyId,
        member_id: memberId,
        status: 'approved',
        partner: null,
        occurred_at: '2026-02-10T00:00:00.000Z',
      },
    ]);
  });

  it('flags collections exceeding limit in tooMany without truncating silently', async () => {
    const id1 = new Types.ObjectId('650000000000000000000011').toHexString();
    const id2 = new Types.ObjectId('650000000000000000000012').toHexString();
    await pool.query(
      `INSERT INTO ${schema}.conversions (
         id, conversion_id, offer_id, offer_name, merchant_id,
         conversion_status, datetime_conversion, currency, sale_amount, payout
       ) VALUES
       ($1, 1, 10, 'Shop', 20, 'pending', '2026-02-10T00:00:00.000Z', 'THB', '10.00', '1.00'),
       ($2, 2, 10, 'Shop', 20, 'pending', '2026-02-11T00:00:00.000Z', 'THB', '10.00', '1.00')`,
      [id1, id2],
    );

    const res = await adapter.readMonth('2026-02', 1);
    expect(res.tooMany).toEqual(['conversions']);
    expect(res.found.conversions).toBe(2);
  });
}

describePostgres('PartnerArchiveReadPort contract (PostgreSQL 19)', () => {
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('partnerarchive');
    pool = server.newPool(8);
    await applyAllMigrations(pool, schema);
  }, 30_000);

  afterAll(async () => {
    await server?.stop();
  });

  describe('UTC', () => {
    registerPartnerArchiveReadSpecs(
      () => pool,
      () => schema,
    );
  });

  describeZones(`TimeZone ${ZONE}`, () => {
    let zonedPool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query<{ name: string }>(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = current.rows[0].name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonedPool = server.newPool(8);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    registerPartnerArchiveReadSpecs(
      () => zonedPool,
      () => schema,
    );
  });
});
