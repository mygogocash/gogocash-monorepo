import { randomBytes } from 'node:crypto';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { pgSql, pgTable, toPgExecutor } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import { PointLedgerReadPostgresAdapter } from './point-ledger-read.postgres.adapter';
import {
  describePointLedgerReadPortContract,
  SLOW_POINT_ROWS,
  type PointLedgerSeed,
} from './point-ledger-read.port.contract';
import { insertQuestRow } from './quest-postgres.mapper';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[point-ledger-read postgres spec] skipped: ${skipReason}`);
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;
const HEX_24_RE = /^[0-9a-f]{24}$/i;

function hexOrRandom(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && HEX_24_RE.test(value)) {
    return value.toLowerCase();
  }
  return randomBytes(12).toString('hex');
}

function iso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' || typeof value === 'number') {
    const dt = new Date(value);
    return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
  }
  return null;
}

async function createBrokenLedgerViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".users AS
    SELECT t.* FROM "${schema}".users AS t, (VALUES (0)) AS _v(n)
    WHERE (1 / _v.n) = 1;
    CREATE VIEW "${brokenSchema}".points AS
    SELECT t.* FROM "${schema}".points AS t, (VALUES (0)) AS _v(n)
    WHERE (1 / _v.n) = 1;
    CREATE VIEW "${brokenSchema}".conversions AS
    SELECT t.* FROM "${schema}".conversions AS t, (VALUES (0)) AS _v(n)
    WHERE (1 / _v.n) = 1;
    CREATE VIEW "${brokenSchema}".referralpayouts AS
    SELECT t.* FROM "${schema}".referralpayouts AS t, (VALUES (0)) AS _v(n)
    WHERE (1 / _v.n) = 1;
    CREATE VIEW "${brokenSchema}".quests AS
    SELECT t.* FROM "${schema}".quests AS t, (VALUES (0)) AS _v(n)
    WHERE (1 / _v.n) = 1;
  `);
}

async function seedLedger(
  pool: Pool,
  schema: string,
  seed: PointLedgerSeed,
): Promise<void> {
  const exec = toPgExecutor(pool);

  for (const row of seed.users ?? []) {
    const id = hexOrRandom(row._id);
    const refBy = row.referred_by;
    const refByStr =
      refBy instanceof Types.ObjectId
        ? refBy.toHexString()
        : typeof refBy === 'string'
          ? refBy
          : null;
    const refByKind =
      refBy instanceof Types.ObjectId
        ? 'objectid'
        : typeof refBy === 'string'
          ? 'string'
          : null;
    await exec.execute(pgSql`
      INSERT INTO ${pgTable('users', schema)} (
        id, id_firebase, username, country, referred_by, referred_by_kind,
        referral_code, created_at, updated_at
      ) VALUES (
        ${id},
        ${String(row.id_firebase ?? `fb-${id}`)},
        ${row.username === undefined || row.username === null ? null : String(row.username)},
        ${row.country === undefined || row.country === null ? null : String(row.country)},
        ${refByStr},
        ${refByKind},
        ${row.referral_code === undefined || row.referral_code === null ? null : String(row.referral_code)},
        ${iso(row.createdAt)}::timestamptz,
        ${iso(row.updatedAt)}::timestamptz
      )
      ON CONFLICT (id) DO NOTHING
    `);
  }

  for (const row of seed.points ?? []) {
    const id = hexOrRandom(row._id);
    const rawUserId = row.user_id;
    const isUserObjId = rawUserId instanceof Types.ObjectId;
    const userIdKind = isUserObjId ? 'objectid' : 'string';
    const userIdVal =
      rawUserId instanceof Types.ObjectId
        ? rawUserId.toHexString()
        : String(rawUserId ?? '');

    const rawRefId = row.referral_id;
    let referralId: string | null = null;
    let referralIdKind: string | null = null;
    if (rawRefId !== null && rawRefId !== undefined) {
      if (rawRefId instanceof Types.ObjectId) {
        referralIdKind = 'objectid';
        referralId = rawRefId.toHexString();
      } else {
        referralIdKind = 'string';
        referralId = String(rawRefId);
      }
    }

    const conversionIdNum =
      typeof row.conversion_id === 'number'
        ? row.conversion_id
        : typeof row.conversion_id === 'string' &&
            row.conversion_id.trim() !== ''
          ? Number(row.conversion_id)
          : null;
    const isPointNum = typeof row.point === 'number';
    const pointNum = isPointNum ? (row.point as number) : 0;
    const pointKind = isPointNum
      ? 'number'
      : typeof row.point === 'string'
        ? 'text'
        : 'other';
    const pointRaw = isPointNum ? null : JSON.stringify(row.point ?? null);
    const extra: Row = {};

    await exec.execute(pgSql`
      INSERT INTO ${pgTable('points', schema)} (
        id, user_id, user_id_kind, referral_id, referral_id_kind,
        point, point_kind, point_raw, conversion_id, type, action, idempotency_key,
        created_at, updated_at, extra
      ) VALUES (
        ${id},
        ${userIdVal},
        ${userIdKind},
        ${referralId},
        ${referralIdKind},
        ${pointNum},
        ${pointKind},
        ${pointRaw}::jsonb,
        ${conversionIdNum !== null && Number.isFinite(conversionIdNum) ? conversionIdNum : null},
        ${String(row.type ?? 'add')},
        ${String(row.action ?? 'purchase')},
        ${row.idempotency_key === undefined || row.idempotency_key === null ? null : String(row.idempotency_key)},
        ${iso(row.createdAt ?? new Date())}::timestamptz,
        ${iso(row.updatedAt ?? row.createdAt ?? new Date())}::timestamptz,
        ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
      )
    `);
  }

  let synthConvCounter = -900_000;
  for (const row of seed.conversions ?? []) {
    const id = hexOrRandom(row._id);
    const convId =
      typeof row.conversion_id === 'number' ||
      typeof row.conversion_id === 'bigint'
        ? String(row.conversion_id)
        : String(synthConvCounter--);

    const rawUserId = row.user_id;
    const userId =
      rawUserId instanceof Types.ObjectId ? rawUserId.toHexString() : null;
    const userIdKind = userId
      ? 'objectid'
      : typeof rawUserId === 'string'
        ? 'string'
        : null;
    const userIdRaw =
      !userId && rawUserId !== undefined && rawUserId !== null
        ? JSON.stringify(rawUserId)
        : null;

    await exec.execute(pgSql`
      INSERT INTO ${pgTable('conversions', schema)} (
        id, conversion_id, offer_id, offer_name, merchant_id,
        user_id, user_id_kind, user_id_raw, conversion_status, datetime_conversion,
        currency, sale_amount, payout, quest_synthetic_reward,
        referral_bonus_payout_key, referral_bonus_settled_at,
        referral_bonus_void_reason, referral_bonus_reversal_open_at,
        referral_bonus_reversal_final_at, created_at, updated_at
      ) VALUES (
        ${id},
        ${convId}::bigint,
        ${String(row.offer_id ?? 0)}::bigint,
        ${String(row.offer_name ?? 'Shop')},
        ${String(row.merchant_id ?? 0)}::bigint,
        ${userId},
        ${userIdKind},
        ${userIdRaw}::jsonb,
        ${String(row.conversion_status ?? 'approved')},
        ${iso(row.datetime_conversion ?? new Date())}::timestamptz,
        ${String(row.currency ?? 'THB')},
        ${String(row.sale_amount ?? 0)}::numeric,
        ${String(row.payout ?? 0)}::numeric,
        ${typeof row.quest_synthetic_reward === 'boolean' ? row.quest_synthetic_reward : null},
        ${row.referral_bonus_payout_key === undefined || row.referral_bonus_payout_key === null ? null : String(row.referral_bonus_payout_key)},
        ${iso(row.referral_bonus_settled_at)}::timestamptz,
        ${row.referral_bonus_void_reason === undefined || row.referral_bonus_void_reason === null ? null : String(row.referral_bonus_void_reason)},
        ${iso(row.referral_bonus_reversal_open_at)}::timestamptz,
        ${iso(row.referral_bonus_reversal_final_at)}::timestamptz,
        ${iso(row.createdAt)}::timestamptz,
        ${iso(row.updatedAt)}::timestamptz
      )
    `);
  }

  for (const row of seed.referralpayouts ?? []) {
    const id = hexOrRandom(row._id);
    await exec.execute(pgSql`
      INSERT INTO ${pgTable('referralpayouts', schema)} (
        id, referrer_id, referee_id, source_conversion_id,
        source_payout_key, source_amount, source_net_cashback,
        percent, bonus_amount, idempotency_key,
        voided_at, paid_at, created_at, updated_at
      ) VALUES (
        ${id},
        ${hexOrRandom(row.referrer_id)},
        ${hexOrRandom(row.referee_id)},
        ${String(row.source_conversion_id ?? 1)}::bigint,
        ${String(row.source_payout_key ?? `src:${id}`)},
        ${String(row.source_amount ?? 100)}::numeric,
        ${row.source_net_cashback === undefined || row.source_net_cashback === null ? null : String(row.source_net_cashback)}::numeric,
        ${String(row.percent ?? 15)}::numeric,
        ${String(row.bonus_amount ?? 10)}::numeric,
        ${String(row.idempotency_key ?? `key:${id}`)},
        ${iso(row.voided_at)}::timestamptz,
        ${iso(row.paid_at)}::timestamptz,
        ${iso(row.createdAt ?? new Date())}::timestamptz,
        ${iso(row.updatedAt ?? new Date())}::timestamptz
      )
    `);
  }

  for (const row of seed.quests ?? []) {
    await insertQuestRow(exec, pgTable('quests', schema), row);
  }
}

describePostgres('PointLedgerReadPostgresAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let slowSchema: string;
  let slowDataSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    slowDataSchema = await server.createSchema('slowdata');
    slowSchema = await server.createSchema('slow');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await applyAllMigrations(pool, slowDataSchema);
    await createBrokenLedgerViews(pool, schema, brokenSchema);

    // Seed slow points in slowDataSchema and expose a 25ms-per-row sleeping view
    // so runWithStatementTimeout('2000ms') aborts with PostgreSQL 57014.
    const repeatCount = Math.max(120, SLOW_POINT_ROWS.length);
    const expanded = Array.from({ length: repeatCount }, (_, idx) => {
      const base = SLOW_POINT_ROWS[idx % SLOW_POINT_ROWS.length];
      return {
        ...base,
        _id: new Types.ObjectId(),
        idempotency_key: `slow:${idx}`,
      };
    });
    await seedLedger(pool, slowDataSchema, { points: expanded });
    await pool.query(`
      CREATE VIEW "${slowSchema}".points AS
      SELECT t.* FROM "${slowDataSchema}".points AS t
      WHERE pg_sleep(0.025) IS NOT NULL;
      CREATE VIEW "${slowSchema}".users AS
      SELECT t.* FROM "${schema}".users AS t;
      CREATE VIEW "${slowSchema}".conversions AS
      SELECT t.* FROM "${schema}".conversions AS t;
      CREATE VIEW "${slowSchema}".referralpayouts AS
      SELECT t.* FROM "${schema}".referralpayouts AS t;
      CREATE VIEW "${slowSchema}".quests AS
      SELECT t.* FROM "${schema}".quests AS t;
    `);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const reset = async () => {
    const exec = toPgExecutor(pool);
    await exec.execute(pgSql`DELETE FROM ${pgTable('points', schema)}`);
    await exec.execute(
      pgSql`DELETE FROM ${pgTable('referralpayouts', schema)}`,
    );
    await exec.execute(pgSql`DELETE FROM ${pgTable('conversions', schema)}`);
    await exec.execute(pgSql`DELETE FROM ${pgTable('quests', schema)}`);
    await exec.execute(pgSql`DELETE FROM ${pgTable('users', schema)}`);
  };

  describePointLedgerReadPortContract('PostgreSQL', () => ({
    port: () => new PointLedgerReadPostgresAdapter(pool, schema),
    brokenPort: () => new PointLedgerReadPostgresAdapter(pool, brokenSchema),
    slowPort: () => new PointLedgerReadPostgresAdapter(pool, slowSchema),
    reset,
    seed: (rows) => seedLedger(pool, schema, rows),
    capabilities: { distinctLookupCollection: false },
    isTimeLimitError: (err) =>
      typeof err === 'object' &&
      err !== null &&
      (err as { code?: unknown }).code === '57014',
    refusal: () => ({ code: '22012' }),
  }));

  describeZones('monthly window boundaries under America/New_York', () => {
    it('joins conversion dates and computes window sums in UTC under America/New_York', async () => {
      await reset();
      const member = new Types.ObjectId('6561d0000000000000000001');
      const start = new Date('2026-10-01T00:00:00.000Z');
      const end = new Date('2026-10-31T23:59:59.999Z');
      await seedLedger(pool, schema, {
        conversions: [
          {
            conversion_id: 9501,
            datetime_conversion: start,
          },
        ],
        points: [
          {
            user_id: member,
            type: 'add',
            action: 'purchase',
            point: 42,
            conversion_id: 9501,
            createdAt: new Date('2026-11-05T00:00:00.000Z'),
          },
        ],
      });

      const result = await withSessionTimeZone('America/New_York', async () => {
        const tzPool = server.newPool(1);
        try {
          return await new PointLedgerReadPostgresAdapter(
            tzPool,
            schema,
          ).pointsInWindow(member, start, end);
        } finally {
          await tzPool.end();
        }
      });
      expect(result?.totalPoints).toBe(42);
    });
  });
});
