import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { DirectPgTransactionAdapter } from 'src/data-access/postgres/pg-sql';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { PostgresReferralProgrammeAdapter } from './referral-programme.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[referral-programme postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function registerReferralProgrammeSpecs(
  getPool: () => Pool,
  getSchema: () => string,
) {
  let pool: Pool;
  let schema: string;
  let adapter: PostgresReferralProgrammeAdapter;
  let txAdapter: DirectPgTransactionAdapter;

  beforeAll(() => {
    pool = getPool();
    schema = getSchema();
    adapter = new PostgresReferralProgrammeAdapter(pool, schema);
    txAdapter = new DirectPgTransactionAdapter(pool);
  });

  beforeEach(async () => {
    await pool.query(
      `TRUNCATE TABLE ${schema}.fee_rates, ${schema}.referralprogrammes RESTART IDENTITY CASCADE`,
    );
  });

  it('reads fee_rates.referral_bonus_percent and respects non-number kind', async () => {
    expect(await adapter.readReferralBonusPercent()).toBeNull();
    const id = new Types.ObjectId().toHexString();
    await pool.query(
      `INSERT INTO ${schema}.fee_rates (id, referral_bonus_percent, referral_bonus_percent_stored, referral_bonus_percent_kind)
       VALUES ($1, '12.50', TRUE, 'number')`,
      [id],
    );
    expect(await adapter.readReferralBonusPercent()).toBe(12.5);
  });

  it('creates singleton, draws start lines once without overwriting, and enforces optimistic updated_at', async () => {
    const t1 = new Date('2026-05-01T10:00:00.000Z');
    const t2 = new Date('2026-05-02T10:00:00.000Z');
    const drawn1 = await adapter.ensureSingletonAndSetStartLine(
      'referral_programme',
      'inviter_bonus_started_at',
      t1,
    );
    expect(drawn1?.toISOString()).toBe(t1.toISOString());

    const drawn2 = await adapter.ensureSingletonAndSetStartLine(
      'referral_programme',
      'inviter_bonus_started_at',
      t2,
    );
    expect(drawn2?.toISOString()).toBe(t1.toISOString());

    const row = await adapter.readProgrammeRow();
    const loadedVersion = row?.updatedAt as Date;
    expect(loadedVersion).toBeInstanceOf(Date);

    const ok = await txAdapter.run(async (tx) =>
      adapter.updateProgrammeReturningPauseBefore({
        filterVersion: loadedVersion,
        update: {
          $set: { referral_bonus_paused: true, cash_tag_en: 'Bonus' },
        },
        tx,
      }),
    );
    expect(ok).toEqual({ matched: true, beforePaused: false });

    const stale = await adapter.updateProgramme({
      filterVersion: loadedVersion,
      update: { $set: { cash_tag_en: 'Stale' } },
    });
    expect(stale.matchedCount).toBe(0);

    const latest = await adapter.readProgrammeRow();
    expect(latest?.cash_tag_en).toBe('Bonus');
    expect(latest?.referral_bonus_paused).toBe(true);
  });
}

describePostgres('ReferralProgrammePort contract (PostgreSQL 19)', () => {
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('refprog');
    pool = server.newPool(8);
    await applyAllMigrations(pool, schema);
  }, 30_000);

  afterAll(async () => {
    await server?.stop();
  });

  describe('UTC', () => {
    registerReferralProgrammeSpecs(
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

    registerReferralProgrammeSpecs(
      () => zonedPool,
      () => schema,
    );
  });
});
