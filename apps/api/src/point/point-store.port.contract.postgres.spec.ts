import { randomBytes } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
} from '@nestjs/common';
import {
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { MembershipTier } from 'src/admin/membership/schemas/membership-tier.schema';
import { Brand } from 'src/brand/schemas/brand.schema';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import {
  pgDirectExecutorOf,
  pgSql,
  pgTable,
  toPgExecutor,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { PointLedgerReadPort } from './point-ledger-read.port';
import {
  MongoPointStoreAdapter,
  POINT_STORE_PORT_PROVIDER,
} from './point-store.mongo.adapter';
import {
  PointStorePort,
  type MemberLockedCreditRecord,
  type MemberLockedCreditRefusals,
} from './point-store.port';
import { PostgresPointStoreAdapter } from './point-store.postgres.adapter';
import { PointService } from './point.service';
import { PURCHASE_BALANCE_ONLY_ACTION } from './purchase-balance-only';
import { insertQuestRow } from './quest-postgres.mapper';
import { Point } from './schemas/point.schema';
import { Quest } from './schemas/quest.schema';
import { SocialReward } from './schemas/social-reward.schema';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[point-store postgres spec] skipped: ${skipReason}`);
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const adminActor = {
  id: '650000000000000000000001',
  label: 'ops@gogocash.co',
  email: 'ops@gogocash.co',
};

function newHexId(): string {
  return randomBytes(12).toString('hex');
}

function makeBrokenSchemaSql(schema: string, brokenSchema: string): string {
  const tables = [
    'users',
    'points',
    'conversions',
    'offers',
    'quests',
    'social_rewards',
    'deeplinks',
    'membership_tiers',
    'brands',
    'admin_activity_events',
  ];
  return tables
    .map(
      (t) =>
        `CREATE VIEW "${brokenSchema}"."${t}" AS SELECT t.* FROM "${schema}"."${t}" AS t, (VALUES (0)) AS _v(n) WHERE (1 / _v.n) = 1;`,
    )
    .join('\n');
}

describe('PointStorePort DI & provider wiring', () => {
  const savedStore = process.env.DATA_STORE;
  const savedPgUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (savedStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = savedStore;
    if (savedPgUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = savedPgUrl;
  });

  it('injects PointStorePort at index 0 and keeps PointLedgerReadPort non-optional with zero @InjectModel', () => {
    const params = (Reflect.getMetadata(PARAMTYPES_METADATA, PointService) ??
      []) as unknown[];
    const optional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      PointService,
    ) ?? []) as number[];
    const declared = (Reflect.getMetadata(
      SELF_DECLARED_DEPS_METADATA,
      PointService,
    ) ?? []) as Array<{ index: number; param?: unknown }>;

    expect(params[0]).toBe(PointStorePort);
    expect(optional.includes(0)).toBe(false);

    const ledgerIdx = params.indexOf(PointLedgerReadPort);
    expect(ledgerIdx).toBeGreaterThan(0);
    expect(optional.includes(ledgerIdx)).toBe(false);

    const injectedModelTokens = declared.filter(
      (d) => typeof d.param === 'string' && d.param.endsWith('Model'),
    );
    expect(injectedModelTokens).toEqual([]);
  });

  it('supports legacy 17-arg positional PointService constructor and Object.create fallback', async () => {
    const mockUserModel = {
      findOne: jest.fn().mockResolvedValue(null),
    };
    const svc = new PointService(
      mockUserModel,
      {},
      {},
      {},
      {},
      {},
      {},
      {},
      {},
      {},
      {},
      {},
      {},
    );
    await expect(
      svc.getMyQuestRankList(new Types.ObjectId().toHexString()),
    ).rejects.toThrow('User not found');
    expect(mockUserModel.findOne).toHaveBeenCalledTimes(1);

    const protoSvc = Object.create(PointService.prototype) as PointService & {
      userModel: unknown;
    };
    protoSvc.userModel = mockUserModel;
    await expect(
      protoSvc.getMyQuestRankList(new Types.ObjectId().toHexString()),
    ).rejects.toThrow('User not found');
    expect(mockUserModel.findOne).toHaveBeenCalledTimes(2);
  });

  it('builds MongoPointStoreAdapter by default and fails closed if any required Mongoose model is missing', () => {
    delete process.env.DATA_STORE;
    const dummyModels = Array.from({ length: 9 }, () => ({}));
    const adapter = POINT_STORE_PORT_PROVIDER.useFactory(null, ...dummyModels);
    expect(adapter).toBeInstanceOf(MongoPointStoreAdapter);

    // Omitting Brand (index 9 after pool) is allowed
    const withoutBrand = POINT_STORE_PORT_PROVIDER.useFactory(
      null,
      ...dummyModels.slice(0, 8),
      undefined,
    );
    expect(withoutBrand).toBeInstanceOf(MongoPointStoreAdapter);

    const requiredNames = [
      'User',
      'Point',
      'Conversion',
      'Offer',
      'Quest',
      'SocialReward',
      'Deeplink',
      'MembershipTier',
    ];
    for (let i = 0; i < requiredNames.length; i += 1) {
      const args = [...dummyModels];
      args[i] = undefined;
      expect(() => POINT_STORE_PORT_PROVIDER.useFactory(null, ...args)).toThrow(
        `missing ${requiredNames[i]}`,
      );
    }
  });

  it('builds PostgresPointStoreAdapter when DATA_STORE=postgres and fails closed when POSTGRES_POOL is missing', () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/db?sslmode=require';
    const fakePool = { query: jest.fn(), connect: jest.fn() };
    const adapter = POINT_STORE_PORT_PROVIDER.useFactory(fakePool);
    expect(adapter).toBeInstanceOf(PostgresPointStoreAdapter);

    expect(() => POINT_STORE_PORT_PROVIDER.useFactory(null)).toThrow(
      POSTGRES_POOL_MISSING_MESSAGE,
    );
    expect(POINT_STORE_PORT_PROVIDER.inject).toEqual([
      { token: POSTGRES_POOL, optional: true },
      { token: getModelToken(User.name), optional: true },
      { token: getModelToken(Point.name), optional: true },
      { token: getModelToken(Conversion.name), optional: true },
      { token: getModelToken(Offer.name), optional: true },
      { token: getModelToken(Quest.name), optional: true },
      { token: getModelToken(SocialReward.name), optional: true },
      { token: getModelToken(Deeplink.name), optional: true },
      { token: getModelToken(MembershipTier.name), optional: true },
      { token: getModelToken(Brand.name), optional: true },
    ]);
  });
});

describePostgres('PointStorePort Postgres contract (PG19)', () => {
  let pg: TestPostgres;
  let schemaSeq = 0;

  beforeAll(async () => {
    pg = await startTestPostgres();
  }, 60_000);

  afterAll(async () => {
    await pg?.stop();
  });

  async function setupSchema(targetPool: Pool) {
    schemaSeq += 1;
    const schema = `ps_contract_${schemaSeq}`;
    const brokenSchema = `ps_broken_${schemaSeq}`;
    await targetPool.query(`CREATE SCHEMA "${schema}"`);
    await targetPool.query(`CREATE SCHEMA "${brokenSchema}"`);
    await applyAllMigrations(targetPool, schema);
    await targetPool.query(makeBrokenSchemaSql(schema, brokenSchema));
    return {
      schema,
      brokenSchema,
      adapter: new PostgresPointStoreAdapter(targetPool, schema),
      brokenAdapter: new PostgresPointStoreAdapter(targetPool, brokenSchema),
    };
  }

  async function runWithZone(
    tz: string,
    fn: (ctx: {
      pool: Pool;
      schema: string;
      brokenSchema: string;
      adapter: PostgresPointStoreAdapter;
      brokenAdapter: PostgresPointStoreAdapter;
    }) => Promise<void>,
  ): Promise<void> {
    await withSessionTimeZone(tz, async () => {
      const tzPool = pg.newPool(2);
      try {
        const ctx = await setupSchema(tzPool);
        await fn({ pool: tzPool, ...ctx });
      } finally {
        await tzPool.end();
      }
    });
  }

  /** A new schema, with the member-lock credit and its lock counter (#9046). */
  async function memberLockFixture(pool: Pool) {
    const { schema, adapter } = await setupSchema(pool);
    const db = toPgExecutor(pool);
    const usersTable = pgTable('users', schema);
    const pointsTable = pgTable('points', schema);
    // withdraw_lock_seq is a bigint: pg reads it back as text.
    const lockSeq = async (id: string) =>
      (
        await db.queryOne<{ seq: number | null }>(pgSql`
          SELECT withdraw_lock_seq::int AS seq FROM ${usersTable} WHERE id = ${id}
        `)
      )?.seq;
    const credit = (
      userId: string,
      key: string,
      refusals: MemberLockedCreditRefusals = { closed: true },
    ) =>
      adapter.creditPointsUnderMemberLock(
        {
          userId,
          point: 3,
          conversion_id: 0,
          type: 'add',
          action: 'ad_reward',
          idempotency_key: key,
        },
        refusals,
      );
    return { schema, adapter, db, usersTable, pointsTable, lockSeq, credit };
  }

  it('credits points under the member lock: a spent key replays first, a merged or missing member writes nothing, one key sent twice at once is one row (#9046)', async () => {
    const pool = pg.newPool(4);
    try {
      const { db, usersTable, pointsTable, lockSeq, credit } =
        await memberLockFixture(pool);
      const memberId = newHexId();
      const keptId = newHexId();
      const mergedId = newHexId();
      await db.execute(pgSql`
        INSERT INTO ${usersTable} (id, id_firebase, email, withdraw_lock_seq)
        VALUES (${memberId}, ${`fb-${memberId}`}, 'member@example.com', 2)
      `);
      await db.execute(pgSql`
        INSERT INTO ${usersTable} (id, id_firebase, email)
        VALUES (${keptId}, ${`fb-${keptId}`}, 'kept@example.com')
      `);
      await db.execute(pgSql`
        INSERT INTO ${usersTable} (id, id_firebase, email, merged_into_user_id, withdraw_lock_seq)
        VALUES (${mergedId}, ${`fb-${mergedId}`}, 'merged@example.com', ${keptId}, 5)
      `);
      const pointRows = () =>
        db.query<{ user_id: string; point: number; idempotency_key: string }>(
          pgSql`
            SELECT user_id, point, idempotency_key
            FROM ${pointsTable}
            ORDER BY idempotency_key
          `,
        );
      const first = await credit(memberId, 'ssv:pg-1');
      expect(first).toMatchObject({
        outcome: 'inserted',
        value: { point: 3, action: 'ad_reward', idempotency_key: 'ssv:pg-1' },
      });
      expect(await lockSeq(memberId)).toBe(3);
      // A spent key replays with no second row, and never locks.
      await expect(credit(memberId, 'ssv:pg-1')).resolves.toMatchObject({
        outcome: 'replayed',
        value: { idempotency_key: 'ssv:pg-1' },
      });
      expect(await lockSeq(memberId)).toBe(3);

      // A merged member and a missing one: nothing written, no lock taken.
      await expect(credit(mergedId, 'ssv:pg-2')).resolves.toEqual({
        outcome: 'merged',
      });
      await expect(credit(newHexId(), 'ssv:pg-3')).resolves.toEqual({
        outcome: 'missing',
      });
      expect(await lockSeq(mergedId)).toBe(5);

      // A key paid before the member was merged still replays first.
      await db.execute(pgSql`
        UPDATE ${usersTable} SET merged_into_user_id = ${keptId} WHERE id = ${memberId}
      `);
      await expect(credit(memberId, 'ssv:pg-1')).resolves.toMatchObject({
        outcome: 'replayed',
      });
      expect(await lockSeq(memberId)).toBe(3);

      // One key sent twice at once: one row, one lock, the loser replays.
      const twice = await Promise.all([
        credit(keptId, 'ssv:pg-4'),
        credit(keptId, 'ssv:pg-4'),
      ]);
      expect(twice.map((answer) => answer.outcome).sort()).toEqual([
        'inserted',
        'replayed',
      ]);
      expect(await lockSeq(keptId)).toBe(1);

      expect(await pointRows()).toEqual([
        { user_id: memberId, point: 3, idempotency_key: 'ssv:pg-1' },
        { user_id: keptId, point: 3, idempotency_key: 'ssv:pg-4' },
      ]);
    } finally {
      await pool.end();
    }
  });

  it('refuses a closed member on the locked row when asked, pays one when not, replays a paid key first, and reads the merge state (#9046 review)', async () => {
    const pool = pg.newPool(2);
    try {
      const { adapter, db, usersTable, lockSeq, credit } =
        await memberLockFixture(pool);
      const anonymizedId = newHexId();
      const deletingId = newHexId();
      const keptId = newHexId();
      const mergedId = newHexId();
      await db.execute(pgSql`
        INSERT INTO ${usersTable} (id, id_firebase, email, withdraw_lock_seq, anonymized_at)
        VALUES (${anonymizedId}, ${`fb-${anonymizedId}`}, 'anonymized@example.com', 1, now())
      `);
      await db.execute(pgSql`
        INSERT INTO ${usersTable} (id, id_firebase, email, withdraw_lock_seq, deletion_scheduled_for)
        VALUES (${deletingId}, ${`fb-${deletingId}`}, 'deleting@example.com', 1, now())
      `);
      await db.execute(pgSql`
        INSERT INTO ${usersTable} (id, id_firebase, email)
        VALUES (${keptId}, ${`fb-${keptId}`}, 'kept@example.com')
      `);
      await db.execute(pgSql`
        INSERT INTO ${usersTable} (id, id_firebase, email, merged_into_user_id)
        VALUES (${mergedId}, ${`fb-${mergedId}`}, 'merged@example.com', ${keptId})
      `);

      for (const id of [anonymizedId, deletingId]) {
        const key = `ssv:pg-closed-${id}`;
        // Refused: the throw rolls the lock bump back.
        await expect(credit(id, key)).resolves.toEqual({ outcome: 'closed' });
        expect(await lockSeq(id)).toBe(1);
        await expect(credit(id, key, { closed: false })).resolves.toMatchObject(
          { outcome: 'inserted', value: { idempotency_key: key } },
        );
        expect(await lockSeq(id)).toBe(2);
        // Paid: the key replays before the closed refusal, and locks nothing.
        await expect(credit(id, key)).resolves.toMatchObject({
          outcome: 'replayed',
          value: { idempotency_key: key },
        });
        expect(await lockSeq(id)).toBe(2);
      }

      await expect(adapter.memberMergeState(keptId)).resolves.toBe('open');
      await expect(adapter.memberMergeState(mergedId)).resolves.toBe('merged');
      await expect(adapter.memberMergeState(newHexId())).resolves.toBe(
        'missing',
      );
    } finally {
      await pool.end();
    }
  });

  it('reads a merge pointer or a closed date kept only in its raw column as stored, as Mongo reads any stored value (#9046 round 4)', async () => {
    const pool = pg.newPool(2);
    try {
      const { adapter, db, usersTable, pointsTable, lockSeq, credit } =
        await memberLockFixture(pool);
      // The user adapter keeps a value it cannot type only in the raw
      // column: a merge pointer that is not an id, and a closed date that
      // is not a Date (text also in deletion_scheduled_for_text).
      const rawPointers: unknown[] = ['', 0, {}, 'not-an-id'];
      const rawMergedIds = rawPointers.map(() => newHexId());
      for (const [i, id] of rawMergedIds.entries()) {
        await db.execute(pgSql`
          INSERT INTO ${usersTable} (id, id_firebase, email, withdraw_lock_seq, merged_into_user_id_raw)
          VALUES (${id}, ${`fb-${id}`}, ${`raw-merged-${i}@example.com`}, 1, ${JSON.stringify(rawPointers[i])}::jsonb)
        `);
      }
      // A stored null, as the adapter writes it, and a JSON null: not merged.
      const nullKeyId = newHexId();
      const jsonNullId = newHexId();
      await db.execute(pgSql`
        INSERT INTO ${usersTable} (id, id_firebase, email, withdraw_lock_seq, stored_null_keys)
        VALUES (${nullKeyId}, ${`fb-${nullKeyId}`}, 'null-key@example.com', 1, ARRAY['merged_into_user_id']::text[])
      `);
      await db.execute(pgSql`
        INSERT INTO ${usersTable} (id, id_firebase, email, withdraw_lock_seq, merged_into_user_id_raw)
        VALUES (${jsonNullId}, ${`fb-${jsonNullId}`}, 'json-null@example.com', 1, 'null'::jsonb)
      `);
      const rawAnonymizedId = newHexId();
      const textDeletingId = newHexId();
      const textOnlyDeletingId = newHexId();
      const rawDeletingId = newHexId();
      await db.execute(pgSql`
        INSERT INTO ${usersTable} (id, id_firebase, email, withdraw_lock_seq, anonymized_at_raw)
        VALUES (${rawAnonymizedId}, ${`fb-${rawAnonymizedId}`}, 'raw-anonymized@example.com', 1, ${JSON.stringify('2026-12-01T00:00:00.000Z')}::jsonb)
      `);
      await db.execute(pgSql`
        INSERT INTO ${usersTable} (
          id, id_firebase, email, withdraw_lock_seq,
          deletion_scheduled_for_raw, deletion_scheduled_for_kind, deletion_scheduled_for_text
        )
        VALUES (
          ${textDeletingId}, ${`fb-${textDeletingId}`}, 'text-deleting@example.com', 1,
          ${JSON.stringify('2027-01-01')}::jsonb, 'text', '2027-01-01'
        )
      `);
      // Text with no raw copy: still a date stored, so still closed.
      await db.execute(pgSql`
        INSERT INTO ${usersTable} (
          id, id_firebase, email, withdraw_lock_seq,
          deletion_scheduled_for_kind, deletion_scheduled_for_text
        )
        VALUES (
          ${textOnlyDeletingId}, ${`fb-${textOnlyDeletingId}`}, 'text-only-deleting@example.com', 1,
          'text', '2027-01-01'
        )
      `);
      await db.execute(pgSql`
        INSERT INTO ${usersTable} (id, id_firebase, email, withdraw_lock_seq, deletion_scheduled_for_raw)
        VALUES (${rawDeletingId}, ${`fb-${rawDeletingId}`}, 'raw-deleting@example.com', 1, ${JSON.stringify(1798761600000)}::jsonb)
      `);
      const paidKeys: string[] = [];

      for (const id of rawMergedIds) {
        // Refused by the lock filter itself: no row, no lock bump.
        await expect(credit(id, `ssv:pg-raw-merged-${id}`)).resolves.toEqual({
          outcome: 'merged',
        });
        expect(await lockSeq(id)).toBe(1);
        await expect(adapter.memberMergeState(id)).resolves.toBe('merged');
      }
      for (const id of [nullKeyId, jsonNullId]) {
        await expect(adapter.memberMergeState(id)).resolves.toBe('open');
        const key = `ssv:pg-open-${id}`;
        await expect(credit(id, key)).resolves.toMatchObject({
          outcome: 'inserted',
        });
        expect(await lockSeq(id)).toBe(2);
        paidKeys.push(key);
      }
      for (const id of [
        rawAnonymizedId,
        textDeletingId,
        textOnlyDeletingId,
        rawDeletingId,
      ]) {
        const key = `ssv:pg-raw-closed-${id}`;
        // Refused on the locked row: the throw rolls the lock bump back.
        await expect(credit(id, key)).resolves.toEqual({ outcome: 'closed' });
        expect(await lockSeq(id)).toBe(1);
        // A caller that does not refuse closed members is still paid.
        await expect(credit(id, key, { closed: false })).resolves.toMatchObject(
          { outcome: 'inserted', value: { idempotency_key: key } },
        );
        expect(await lockSeq(id)).toBe(2);
        paidKeys.push(key);
      }

      const written = await db.query<{ idempotency_key: string }>(pgSql`
        SELECT idempotency_key FROM ${pointsTable}
      `);
      expect(written.map((row) => row.idempotency_key).sort()).toEqual(
        [...paidKeys].sort(),
      );
    } finally {
      await pool.end();
    }
  });

  it('answers the replay, never merged, when a rival paid the key and a merge then made the lock miss (#9046 review)', async () => {
    // Three sessions on one member row. A rival credit holds it, its key
    // written but not committed; a merge queues behind the rival; this
    // credit reads no key, then queues behind both. The rival commits, the
    // merge sets the pointer and commits, and this credit's lock misses. Its
    // next statement sees the rival's key (READ COMMITTED): the key is paid.
    const pool = pg.newPool(6);
    const rival = await pool.connect();
    const merge = await pool.connect();
    try {
      const { schema, db, usersTable, pointsTable, lockSeq, credit } =
        await memberLockFixture(pool);
      const memberId = newHexId();
      const keptId = newHexId();
      await db.execute(pgSql`
        INSERT INTO ${usersTable} (id, id_firebase, email, withdraw_lock_seq)
        VALUES (${memberId}, ${`fb-${memberId}`}, 'raced@example.com', 2)
      `);
      await db.execute(pgSql`
        INSERT INTO ${usersTable} (id, id_firebase, email)
        VALUES (${keptId}, ${`fb-${keptId}`}, 'kept@example.com')
      `);
      // Sessions waiting on a lock, on this schema's tables only.
      const untilWaiting = async (sessions: number) => {
        for (let tries = 0; ; tries += 1) {
          const waiting = await db.queryOne<{ n: number }>(pgSql`
            SELECT count(*)::int AS n
            FROM pg_stat_activity
            WHERE wait_event_type = 'Lock'
              AND query LIKE ${`%"${schema}".%`}
          `);
          if ((waiting?.n ?? 0) >= sessions) return;
          if (tries >= 500) {
            throw new Error(`${sessions} session(s) never waited on the row`);
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      };

      const rivalDb = toPgExecutor(rival);
      await rivalDb.execute(pgSql`BEGIN`);
      await rivalDb.execute(pgSql`
        UPDATE ${usersTable}
        SET withdraw_lock_seq = withdraw_lock_seq + 1
        WHERE id = ${memberId}
      `);
      await rivalDb.execute(pgSql`
        INSERT INTO ${pointsTable} (
          id, user_id, user_id_kind, point, conversion_id, "type", action,
          idempotency_key, created_at, updated_at
        ) VALUES (
          ${new Types.ObjectId().toHexString()}, ${memberId}, 'objectid', 3, 0,
          'add', 'ad_reward', 'ssv:pg-raced', now(), now()
        )
      `);

      const mergeDb = toPgExecutor(merge);
      await mergeDb.execute(pgSql`BEGIN`);
      const merging = mergeDb.execute(pgSql`
        UPDATE ${usersTable} SET merged_into_user_id = ${keptId} WHERE id = ${memberId}
      `);
      await untilWaiting(1);

      const answer = credit(memberId, 'ssv:pg-raced');
      await untilWaiting(2);

      await rivalDb.execute(pgSql`COMMIT`);
      await merging;
      await mergeDb.execute(pgSql`COMMIT`);

      await expect(answer).resolves.toMatchObject({
        outcome: 'replayed',
        value: { idempotency_key: 'ssv:pg-raced' },
      });
      // Only the rival's bump: the missed lock took none.
      expect(await lockSeq(memberId)).toBe(3);
      await expect(
        db.queryOne<{ n: number }>(pgSql`
          SELECT count(*)::int AS n FROM ${pointsTable}
        `),
      ).resolves.toEqual({ n: 1 });
    } finally {
      // Destroyed, not returned: a failed test may leave either open.
      rival.release(true);
      merge.release(true);
      await pool.end();
    }
  });

  /**
   * A permit's record for the locked credit (#9095 follow-up), kept in a
   * table of its own in the credit's schema, so the contract sees what
   * commits with the credit and what rolls back with it. Each step runs on
   * the transaction the credit hands it; a step set to fail writes first.
   */
  async function recordProbe(pool: Pool, schema: string) {
    const db = toPgExecutor(pool);
    const table = pgTable('credit_record_probe', schema);
    await db.execute(pgSql`
      CREATE TABLE ${table} (
        id text PRIMARY KEY,
        reason text,
        paid boolean NOT NULL DEFAULT false
      )
    `);
    const inTx = (tx: TransactionToken | null) => {
      if (!tx) throw new Error('the locked credit passes its transaction');
      return pgDirectExecutorOf(tx);
    };
    const recordOf = (
      id: string,
      fails: { store?: Error; mark?: Error } = {},
    ) => {
      const seen = { reads: 0 };
      const record: MemberLockedCreditRecord = {
        async refusedBefore(tx) {
          seen.reads += 1;
          const row = await inTx(tx).queryOne<{ reason: string | null }>(
            pgSql`SELECT reason FROM ${table} WHERE id = ${id}`,
          );
          return typeof row?.reason === 'string';
        },
        async storeClosedRefusal(tx) {
          await inTx(tx).execute(pgSql`
            INSERT INTO ${table} (id, reason) VALUES (${id}, 'member_closed')
          `);
          if (fails.store) throw fails.store;
        },
        async markPaid(tx) {
          await inTx(tx).execute(pgSql`
            INSERT INTO ${table} (id, paid) VALUES (${id}, true)
          `);
          if (fails.mark) throw fails.mark;
        },
      };
      return { record, seen };
    };
    const stateOf = (id: string) =>
      db.queryOne<{ reason: string | null; paid: boolean }>(
        pgSql`SELECT reason, paid FROM ${table} WHERE id = ${id}`,
      );
    return { table, recordOf, stateOf };
  }

  describe('the permit record a rewarded-ad credit passes (#9095 follow-up)', () => {
    async function recordFixture(pool: Pool) {
      const fixture = await memberLockFixture(pool);
      const probe = await recordProbe(pool, fixture.schema);
      const { db, usersTable, pointsTable } = fixture;
      const addMember = async (
        id: string,
        member: { lockSeq?: number; closed?: boolean } = {},
      ) => {
        await db.execute(pgSql`
          INSERT INTO ${usersTable} (id, id_firebase, email, withdraw_lock_seq, deletion_scheduled_for)
          VALUES (
            ${id},
            ${`fb-${id}`},
            ${`member-${id}@example.com`},
            ${member.lockSeq ?? null}::bigint,
            ${member.closed ? new Date().toISOString() : null}::timestamptz
          )
        `);
      };
      const reopen = (id: string) =>
        db.execute(pgSql`
          UPDATE ${usersTable} SET deletion_scheduled_for = NULL WHERE id = ${id}
        `);
      const rowsUnder = async (key: string) =>
        (
          await db.queryOne<{ n: number }>(pgSql`
            SELECT count(*)::int AS n FROM ${pointsTable}
            WHERE idempotency_key = ${key}
          `)
        )?.n;
      // Sessions waiting on a lock, on this schema's tables only.
      const untilWaiting = async (sessions: number) => {
        for (let tries = 0; ; tries += 1) {
          const waiting = await db.queryOne<{ n: number }>(pgSql`
            SELECT count(*)::int AS n
            FROM pg_stat_activity
            WHERE wait_event_type = 'Lock'
              AND query LIKE ${`%"${fixture.schema}".%`}
          `);
          if ((waiting?.n ?? 0) >= sessions) return;
          if (tries >= 500) {
            throw new Error(`${sessions} session(s) never waited on the row`);
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      };
      return {
        ...fixture,
        ...probe,
        addMember,
        reopen,
        rowsUnder,
        untilWaiting,
      };
    }

    it('refuses a credit whose record holds a refusal, read under the lock, though the member is open now: nothing written, no lock bump', async () => {
      const pool = pg.newPool(2);
      try {
        const { db, table, recordOf, addMember, lockSeq, rowsUnder, credit } =
          await recordFixture(pool);
        const memberId = newHexId();
        await addMember(memberId, { lockSeq: 1 });
        await db.execute(pgSql`
          INSERT INTO ${table} (id, reason) VALUES ('permit-refused', 'member_closed')
        `);

        // A caller that refuses no closed member reads the record as well.
        for (const closed of [true, false]) {
          const { record, seen } = recordOf('permit-refused');
          await expect(
            credit(memberId, 'ssv:rec-refused', { closed, record }),
          ).resolves.toEqual({ outcome: 'refused' });
          expect(seen.reads).toBe(1);
        }
        expect(await lockSeq(memberId)).toBe(1);
        expect(await rowsUnder('ssv:rec-refused')).toBe(0);
      } finally {
        await pool.end();
      }
    });

    it("stores a closed member's refusal with the lock bump in one transaction, and the next credit of the record reads it after the member reopens", async () => {
      const pool = pg.newPool(2);
      try {
        const {
          recordOf,
          stateOf,
          addMember,
          reopen,
          lockSeq,
          rowsUnder,
          credit,
        } = await recordFixture(pool);
        const memberId = newHexId();
        await addMember(memberId, { lockSeq: 1, closed: true });

        await expect(
          credit(memberId, 'ssv:rec-closed', {
            closed: true,
            record: recordOf('permit-closed').record,
          }),
        ).resolves.toEqual({ outcome: 'closed' });
        expect(await lockSeq(memberId)).toBe(2);
        expect(await stateOf('permit-closed')).toEqual({
          reason: 'member_closed',
          paid: false,
        });

        await reopen(memberId);
        await expect(
          credit(memberId, 'ssv:rec-closed', {
            closed: true,
            record: recordOf('permit-closed').record,
          }),
        ).resolves.toEqual({ outcome: 'refused' });
        expect(await lockSeq(memberId)).toBe(2);
        expect(await rowsUnder('ssv:rec-closed')).toBe(0);
      } finally {
        await pool.end();
      }
    });

    it("rolls the lock bump back and rejects with the store's own error when a closed member's refusal cannot be stored", async () => {
      const pool = pg.newPool(2);
      try {
        const { recordOf, stateOf, addMember, lockSeq, rowsUnder, credit } =
          await recordFixture(pool);
        const memberId = newHexId();
        await addMember(memberId, { lockSeq: 1, closed: true });
        const failure = new Error('refusal store failed');

        await expect(
          credit(memberId, 'ssv:rec-unstored', {
            closed: true,
            record: recordOf('permit-unstored', { store: failure }).record,
          }),
        ).rejects.toBe(failure);
        expect(await lockSeq(memberId)).toBe(1);
        expect(await stateOf('permit-unstored')).toBeNull();
        expect(await rowsUnder('ssv:rec-unstored')).toBe(0);
      } finally {
        await pool.end();
      }
    });

    it("writes the paid mark with the points, and neither when the mark fails, rejecting with the mark's own error", async () => {
      const pool = pg.newPool(2);
      try {
        const { recordOf, stateOf, addMember, lockSeq, rowsUnder, credit } =
          await recordFixture(pool);
        const memberId = newHexId();
        await addMember(memberId);

        await expect(
          credit(memberId, 'ssv:rec-paid', {
            closed: true,
            record: recordOf('permit-paid').record,
          }),
        ).resolves.toMatchObject({
          outcome: 'inserted',
          value: { idempotency_key: 'ssv:rec-paid' },
        });
        expect(await stateOf('permit-paid')).toEqual({
          reason: null,
          paid: true,
        });
        expect(await lockSeq(memberId)).toBe(1);

        const failure = new Error('paid mark failed');
        await expect(
          credit(memberId, 'ssv:rec-unmarked', {
            closed: true,
            record: recordOf('permit-unmarked', { mark: failure }).record,
          }),
        ).rejects.toBe(failure);
        expect(await rowsUnder('ssv:rec-unmarked')).toBe(0);
        expect(await stateOf('permit-unmarked')).toBeNull();
        expect(await lockSeq(memberId)).toBe(1);

        // The retry pays, with its mark.
        await expect(
          credit(memberId, 'ssv:rec-unmarked', {
            closed: true,
            record: recordOf('permit-unmarked').record,
          }),
        ).resolves.toMatchObject({ outcome: 'inserted' });
        expect(await stateOf('permit-unmarked')).toEqual({
          reason: null,
          paid: true,
        });
        expect(await lockSeq(memberId)).toBe(2);
      } finally {
        await pool.end();
      }
    });

    it('answers a key paid before the credit as the replay, and never reads or writes the record', async () => {
      const pool = pg.newPool(2);
      try {
        const {
          db,
          table,
          recordOf,
          stateOf,
          addMember,
          lockSeq,
          rowsUnder,
          credit,
        } = await recordFixture(pool);
        const memberId = newHexId();
        await addMember(memberId, { lockSeq: 1 });
        await expect(credit(memberId, 'ssv:rec-replay')).resolves.toMatchObject(
          { outcome: 'inserted' },
        );
        await db.execute(pgSql`
          INSERT INTO ${table} (id, reason) VALUES ('permit-replay', 'member_closed')
        `);

        const { record, seen } = recordOf('permit-replay');
        await expect(
          credit(memberId, 'ssv:rec-replay', { closed: true, record }),
        ).resolves.toMatchObject({
          outcome: 'replayed',
          value: { idempotency_key: 'ssv:rec-replay' },
        });
        expect(seen.reads).toBe(0);
        expect(await stateOf('permit-replay')).toEqual({
          reason: 'member_closed',
          paid: false,
        });
        expect(await lockSeq(memberId)).toBe(2);
        expect(await rowsUnder('ssv:rec-replay')).toBe(1);
      } finally {
        await pool.end();
      }
    });

    it('reads a refusal a rival credit of the record committed while this one waited for the lock, though the member reopened before this one took it', async () => {
      // Three sessions on one member row. A rival credit of the same record
      // holds it: the closed member's refusal stored, not committed. The
      // member's reopen queues behind the rival; this credit reads no key,
      // then queues behind both. The rival commits, the reopen commits, and
      // this credit takes the lock on an open member: it reads the rival's
      // refusal under the lock, and writes nothing.
      const pool = pg.newPool(6);
      const rival = await pool.connect();
      const reopener = await pool.connect();
      try {
        const {
          usersTable,
          table,
          recordOf,
          stateOf,
          addMember,
          lockSeq,
          rowsUnder,
          untilWaiting,
          credit,
        } = await recordFixture(pool);
        const memberId = newHexId();
        await addMember(memberId, { lockSeq: 2, closed: true });

        const rivalDb = toPgExecutor(rival);
        await rivalDb.execute(pgSql`BEGIN`);
        await rivalDb.execute(pgSql`
          UPDATE ${usersTable}
          SET withdraw_lock_seq = withdraw_lock_seq + 1
          WHERE id = ${memberId}
        `);
        await rivalDb.execute(pgSql`
          INSERT INTO ${table} (id, reason) VALUES ('permit-raced', 'member_closed')
        `);

        const reopenDb = toPgExecutor(reopener);
        const reopening = reopenDb.execute(pgSql`
          UPDATE ${usersTable} SET deletion_scheduled_for = NULL WHERE id = ${memberId}
        `);
        await untilWaiting(1);

        const { record, seen } = recordOf('permit-raced');
        const answer = credit(memberId, 'ssv:rec-raced', {
          closed: true,
          record,
        });
        await untilWaiting(2);

        await rivalDb.execute(pgSql`COMMIT`);
        await reopening;

        await expect(answer).resolves.toEqual({ outcome: 'refused' });
        expect(seen.reads).toBe(1);
        // Only the rival's bump: the refused credit rolled its own back.
        expect(await lockSeq(memberId)).toBe(3);
        expect(await rowsUnder('ssv:rec-raced')).toBe(0);
        expect(await stateOf('permit-raced')).toEqual({
          reason: 'member_closed',
          paid: false,
        });
      } finally {
        // Destroyed, not returned: a failed test may leave either open.
        rival.release(true);
        reopener.release(true);
        await pool.end();
      }
    });

    it('answers the replay, before reading the record, when a rival paid the key while this credit waited for the lock', async () => {
      const pool = pg.newPool(4);
      const rival = await pool.connect();
      try {
        const {
          usersTable,
          pointsTable,
          table,
          db,
          recordOf,
          addMember,
          lockSeq,
          rowsUnder,
          untilWaiting,
          credit,
        } = await recordFixture(pool);
        const memberId = newHexId();
        await addMember(memberId, { lockSeq: 2 });
        await db.execute(pgSql`
          INSERT INTO ${table} (id, reason) VALUES ('permit-paid-first', 'member_closed')
        `);

        const rivalDb = toPgExecutor(rival);
        await rivalDb.execute(pgSql`BEGIN`);
        await rivalDb.execute(pgSql`
          UPDATE ${usersTable}
          SET withdraw_lock_seq = withdraw_lock_seq + 1
          WHERE id = ${memberId}
        `);
        await rivalDb.execute(pgSql`
          INSERT INTO ${pointsTable} (
            id, user_id, user_id_kind, point, conversion_id, "type", action,
            idempotency_key, created_at, updated_at
          ) VALUES (
            ${new Types.ObjectId().toHexString()}, ${memberId}, 'objectid', 3, 0,
            'add', 'ad_reward', 'ssv:rec-paid-first', now(), now()
          )
        `);

        const { record, seen } = recordOf('permit-paid-first');
        const answer = credit(memberId, 'ssv:rec-paid-first', {
          closed: true,
          record,
        });
        await untilWaiting(1);
        await rivalDb.execute(pgSql`COMMIT`);

        await expect(answer).resolves.toMatchObject({
          outcome: 'replayed',
          value: { idempotency_key: 'ssv:rec-paid-first' },
        });
        expect(seen.reads).toBe(0);
        expect(await lockSeq(memberId)).toBe(3);
        expect(await rowsUnder('ssv:rec-paid-first')).toBe(1);
      } finally {
        rival.release(true);
        await pool.end();
      }
    });
  });

  describeZones.each(['UTC', 'America/New_York'])('timezone=%s', (tz) => {
    it('supports idempotent and legacy point writes, user lookups, and atomic admin point grants with activity & rollbacks', async () => {
      await runWithZone(
        tz,
        async ({ pool, schema, adapter, brokenAdapter }) => {
          const db = toPgExecutor(pool);
          const usersTable = pgTable('users', schema);
          const pointsTable = pgTable('points', schema);
          const activityTable = pgTable('admin_activity_events', schema);

          const memberId = newHexId();
          const mergedId = newHexId();
          const frozenId = newHexId();
          const disabledId = newHexId();
          const closedId = newHexId();
          const selfId = newHexId();

          await db.execute(pgSql`
          INSERT INTO ${usersTable} (id, id_firebase, email, mobile, username, market, withdraw_lock_seq)
          VALUES (${memberId}, ${`fb-${memberId}`}, 'member@example.com', '+66812345678', 'alice', 'TH', 2)
        `);
          await db.execute(pgSql`
          INSERT INTO ${usersTable} (id, id_firebase, email, merged_into_user_id)
          VALUES (${mergedId}, ${`fb-${mergedId}`}, 'merged@example.com', ${memberId})
        `);
          await db.execute(pgSql`
          INSERT INTO ${usersTable} (id, id_firebase, email, wallet_frozen)
          VALUES (${frozenId}, ${`fb-${frozenId}`}, 'frozen@example.com', TRUE)
        `);
          await db.execute(pgSql`
          INSERT INTO ${usersTable} (id, id_firebase, email, disabled)
          VALUES (${disabledId}, ${`fb-${disabledId}`}, 'disabled@example.com', TRUE)
        `);
          await db.execute(pgSql`
          INSERT INTO ${usersTable} (id, id_firebase, email, anonymized_at)
          VALUES (${closedId}, ${`fb-${closedId}`}, 'closed@example.com', '2026-01-01T00:00:00Z'::timestamptz)
        `);
          await db.execute(pgSql`
          INSERT INTO ${usersTable} (id, id_firebase, email)
          VALUES (${selfId}, ${`fb-${selfId}`}, ${adminActor.email})
        `);

          expect(await adapter.userExists(memberId)).toBe(true);
          expect(await adapter.userExists(newHexId())).toBe(false);
          expect(await adapter.findUserIdById(memberId)).toBe(memberId);
          expect(await adapter.findUserIdById('not-an-id')).toBeNull();

          const byEmail = await adapter.findUsersByFieldIn(
            'email',
            ['member@example.com', 'missing@example.com'],
            10,
          );
          expect(byEmail).toHaveLength(1);
          expect(String(byEmail[0]._id)).toBe(memberId);

          // Idempotent add & remove
          const firstAdd = await adapter.upsertIdempotentPoint({
            userId: memberId,
            point: 50,
            conversion_id: 101,
            type: 'add',
            action: 'purchase',
            idempotency_key: 'idem:add:1',
          });
          expect(firstAdd.inserted).toBe(true);
          expect(firstAdd.value?.point).toBe(50);

          const replayAdd = await adapter.upsertIdempotentPoint({
            userId: memberId,
            point: 50,
            conversion_id: 101,
            type: 'add',
            action: 'purchase',
            idempotency_key: 'idem:add:1',
          });
          expect(replayAdd.inserted).toBe(false);
          expect(String(replayAdd.value?._id)).toBe(
            String(firstAdd.value?._id),
          );

          const firstRev = await adapter.upsertIdempotentPoint({
            userId: memberId,
            point: 20,
            conversion_id: 101,
            type: 'remove',
            action: 'purchase_reversal',
            idempotency_key: 'idem:rem:1',
          });
          expect(firstRev.inserted).toBe(true);

          // Legacy insert without idempotency key dedupes on (user, conversion, add, action)
          const leg1 = await adapter.insertPointIfNoLegacyDuplicate({
            userId: memberId,
            point: 15,
            conversion_id: 202,
            action: 'purchase',
          });
          expect(leg1.inserted).toBe(true);
          const leg2 = await adapter.insertPointIfNoLegacyDuplicate({
            userId: memberId,
            point: 15,
            conversion_id: 202,
            action: 'purchase',
          });
          expect(leg2.inserted).toBe(false);
          expect(String(leg2.row._id)).toBe(String(leg1.row._id));

          // Admin grant: atomic point + activity + withdraw_lock_seq bump
          const grantKey = 'admin-grant-key-1';
          const grantInput = {
            recipientId: memberId,
            ledgerEffect: {
              user_id: new Types.ObjectId(memberId),
              conversion_id: 0,
              point: 100,
              type: 'add' as const,
              action: 'admin_grant:welcome',
              idempotency_key: grantKey,
            },
            requestKey: 'req-1',
            actor: adminActor,
            activityInput: (pointId: string) => ({
              actor_type: 'admin' as const,
              actor_id: adminActor.id,
              actor_label: adminActor.label,
              action: 'point.admin_granted',
              entity_type: 'point',
              entity_id: pointId,
              summary: 'Granted 100 points',
              metadata: { user_id: memberId, points: 100 },
            }),
            appendMongoActivity: async () => {},
          };

          const committed = await adapter.commitAdminPointGrant(grantInput);
          expect(committed.replayed).toBe(false);
          expect(committed.granted?.point).toBe(100);

          const seqRow = await db.queryOne<{ withdraw_lock_seq: number }>(pgSql`
          SELECT withdraw_lock_seq FROM ${usersTable} WHERE id = ${memberId}
        `);
          expect(Number(seqRow?.withdraw_lock_seq)).toBe(3);

          const actRow = await db.queryOne<{
            entity_id: string;
            action: string;
          }>(pgSql`
          SELECT entity_id, action FROM ${activityTable}
          WHERE entity_id = ${String(committed.granted?._id)}
        `);
          expect(actRow?.action).toBe('point.admin_granted');

          // Replay with requestKey succeeds
          const replayGrant = await adapter.commitAdminPointGrant(grantInput);
          expect(replayGrant.replayed).toBe(true);
          expect(String(replayGrant.granted?._id)).toBe(
            String(committed.granted?._id),
          );

          // Repeat without requestKey conflicts
          await expect(
            adapter.commitAdminPointGrant({
              ...grantInput,
              requestKey: undefined,
            }),
          ).rejects.toThrow(ConflictException);

          // Refusals: merged, frozen, disabled, closed, self, unknown
          const baseRefusalInput = (uid: string, suffix: string) => ({
            ...grantInput,
            recipientId: uid,
            ledgerEffect: {
              ...grantInput.ledgerEffect,
              user_id: new Types.ObjectId(uid),
              idempotency_key: `admin-grant-${suffix}`,
            },
          });
          await expect(
            adapter.commitAdminPointGrant(baseRefusalInput(mergedId, 'merged')),
          ).rejects.toThrow(ConflictException);
          await expect(
            adapter.commitAdminPointGrant(baseRefusalInput(frozenId, 'frozen')),
          ).rejects.toThrow(ForbiddenException);
          await expect(
            adapter.commitAdminPointGrant(
              baseRefusalInput(disabledId, 'disabled'),
            ),
          ).rejects.toThrow(ForbiddenException);
          await expect(
            adapter.commitAdminPointGrant(baseRefusalInput(closedId, 'closed')),
          ).rejects.toThrow(ForbiddenException);
          await expect(
            adapter.commitAdminPointGrant(baseRefusalInput(selfId, 'self')),
          ).rejects.toThrow(ForbiddenException);
          await expect(
            adapter.commitAdminPointGrant(
              baseRefusalInput(newHexId(), 'ghost'),
            ),
          ).rejects.toThrow(BadRequestException);

          // Atomicity proof: replace admin_activity_events in schema with broken view
          await pool.query(`
          ALTER TABLE "${schema}".admin_activity_events RENAME TO admin_activity_events_real;
          CREATE VIEW "${schema}".admin_activity_events AS
          SELECT t.* FROM "${schema}".admin_activity_events_real AS t, (VALUES (0)) AS _v(n)
          WHERE (1 / _v.n) = 1;
        `);
          await expect(
            adapter.commitAdminPointGrant(
              baseRefusalInput(memberId, 'rollback'),
            ),
          ).rejects.toThrow();
          const rolledBackPoint = await db.queryOne(pgSql`
          SELECT id FROM ${pointsTable} WHERE idempotency_key = 'admin-grant-rollback'
        `);
          expect(rolledBackPoint).toBeNull();
          const seqAfterRollback = await db.queryOne<{
            withdraw_lock_seq: number;
          }>(pgSql`
          SELECT withdraw_lock_seq FROM ${usersTable} WHERE id = ${memberId}
        `);
          expect(Number(seqAfterRollback?.withdraw_lock_seq)).toBe(3);

          // Broken view fails loudly on reads
          await expect(brokenAdapter.userExists(memberId)).rejects.toThrow();
        },
      );
    });

    it('queries conversions, market scopes, quest covering ranges, task_v2 & legacy rank parts, and deeplinks', async () => {
      await runWithZone(
        tz,
        async ({ pool, schema, adapter, brokenAdapter }) => {
          const db = toPgExecutor(pool);
          const usersTable = pgTable('users', schema);
          const pointsTable = pgTable('points', schema);
          const convTable = pgTable('conversions', schema);
          const offersTable = pgTable('offers', schema);
          const brandsTable = pgTable('brands', schema);
          const questsTable = pgTable('quests', schema);
          const deeplinksTable = pgTable('deeplinks', schema);

          const userTh = newHexId();
          const userNullMkt = newHexId();
          const userMy = newHexId();

          await db.execute(pgSql`
          INSERT INTO ${usersTable} (id, id_firebase, username, email, market) VALUES
          (${userTh}, ${`fb-${userTh}`}, 'thuser', 'th@example.com', 'TH'),
          (${userNullMkt}, ${`fb-${userNullMkt}`}, 'nulluser', 'null@example.com', NULL),
          (${userMy}, ${`fb-${userMy}`}, 'myuser', 'my@example.com', 'MY')
        `);

          // Market scope check: TH includes NULL market; MY excludes NULL market
          const thScope = await adapter.userIdsInMarketScope(
            [userTh, userNullMkt, userMy],
            ['TH'],
          );
          expect(thScope).toEqual(new Set([userTh, userNullMkt]));
          const myScope = await adapter.userIdsInMarketScope(
            [userTh, userNullMkt, userMy],
            ['MY'],
          );
          expect(myScope).toEqual(new Set([userMy]));

          // Seed conversions: TH approved, NULL-market paid (legacy), MY approved, and end-round synthetic quest reward
          const convTime = '2026-08-15T10:00:00.000Z';
          await db.execute(pgSql`
          INSERT INTO ${convTable} (
            id, conversion_id, offer_id, offer_name, merchant_id, source,
            aff_sub1, user_id, user_id_kind, conversion_status, currency,
            sale_amount, payout, datetime_conversion, market,
            quest_synthetic_reward, adv_sub2, adv_sub3, adv_sub5, quest_payout_key
          ) VALUES
          (${newHexId()}, 1001, 501, 'ShopA', 77, 'involve',
            ${`user_id:${userTh}`}, ${userTh}, 'objectid', 'approved', 'THB',
            1000, 100, ${convTime}::timestamptz, 'TH',
            NULL, NULL, NULL, NULL, NULL),
          (${newHexId()}, 1002, 502, 'ShopB', 88, 'involve',
            ${`user_id:${userNullMkt}`}, NULL, NULL, 'paid', 'THB',
            500, 50, ${convTime}::timestamptz, NULL,
            NULL, NULL, NULL, NULL, NULL),
          (${newHexId()}, 1003, 501, 'ShopA', 77, 'involve',
            ${`user_id:${userMy}`}, ${userMy}, 'objectid', 'approved', 'MYR',
            200, 20, ${convTime}::timestamptz, 'MY',
            NULL, NULL, NULL, NULL, NULL),
          (${newHexId()}, 1004, 0, 'reward_conversion_quest', 0, 'involve',
            ${`user_id:${userTh}`}, ${userTh}, 'objectid', 'approved', 'THB',
            0, 150, ${convTime}::timestamptz, 'TH',
            TRUE, 'Reward Quest 2026-08-01 - 2026-08-31', 'q1', '1', 'quest:q1:rank:1')
        `);

          const rankUsersMy = await adapter.findQuestRankConversionUsers({
            startDate: '2026-08-01T00:00:00.000Z',
            endDate: '2026-08-31T23:59:59.999Z',
            countrySet: ['MY'],
          });
          expect(rankUsersMy.map((r) => r.user_id)).toEqual([userMy]);

          const rankUsersTh = await adapter.findQuestRankConversionUsers({
            startDate: '2026-08-01T00:00:00.000Z',
            endDate: '2026-08-31T23:59:59.999Z',
            userId: userNullMkt,
            countrySet: ['TH'],
          });
          expect(rankUsersTh.map((r) => r.user_id)).toEqual([userNullMkt]);

          const thConvs = await adapter.findQuestRankUserConversions(
            userNullMkt,
            '2026-08-01T00:00:00.000Z',
            '2026-08-31T23:59:59.999Z',
          );
          expect(thConvs.username).toBe('nulluser');
          expect(thConvs.conversions).toHaveLength(1);
          expect(thConvs.conversions[0].conversion_id).toBe(1002);

          const endRound = await adapter.findQuestEndTRoundConversions(
            '2026-08-01',
            '2026-08-31',
            ['TH'],
          );
          expect(endRound).toHaveLength(1);
          expect(endRound[0].conversion_id).toBe(1004);

          const payoutConvs = await adapter.findQuestRankPayoutConversions(
            'q1',
            [userTh],
          );
          expect(payoutConvs).toHaveLength(1);
          expect(payoutConvs[0].conversion_id).toBe(1004);

          // Brands + Offers + covering Quest + Deeplinks
          const brandEnabledId = newHexId();
          const brandDisabledId = newHexId();
          await db.execute(pgSql`
          INSERT INTO ${brandsTable} (id, brand_name, disabled) VALUES
          (${brandEnabledId}, 'Brand Enabled', FALSE),
          (${brandDisabledId}, 'Brand Disabled', TRUE)
        `);
          const offerActiveId = newHexId();
          const offerDisabledId = newHexId();
          await db.execute(pgSql`
          INSERT INTO ${offersTable} (
            id, offer_id, merchant_id, offer_name, offer_name_display,
            disabled, status, cashback_allowed, extra_point, brand_id,
            countries_iso, countries
          ) VALUES
          (${offerActiveId}, 501, 77, 'Offer 501', 'Shop 501',
            FALSE, 'active', TRUE, 40, ${brandEnabledId},
            '["TH"]'::jsonb, 'TH'),
          (${offerDisabledId}, 502, 88, 'Offer 502', 'Shop 502',
            TRUE, 'active', TRUE, 99, ${brandDisabledId},
            '["TH"]'::jsonb, 'TH')
        `);

          const ggqQuestId = newHexId();
          const sponsorQuestId = newHexId();
          await insertQuestRow(db, questsTable, {
            _id: new Types.ObjectId(ggqQuestId),
            name: 'August GGQ',
            quest_type: 'ggq',
            publication_status: 'published',
            status: 'open',
            reward_model: 'legacy_v1',
            start_date: new Date('2026-07-31T17:00:00.000Z'), // Aug 1 00:00 BKK
            end_date: new Date('2026-08-31T16:59:59.000Z'), // Aug 31 23:59 BKK
            tasks: [
              {
                task_key: 't1',
                task_type: 'brand_purchase',
                offer: new Types.ObjectId(offerActiveId),
                offer_id: 501,
                merchant_id: 77,
                extra_point: 40,
                points: 40,
                enabled: true,
              },
            ],
          });
          await insertQuestRow(db, questsTable, {
            _id: new Types.ObjectId(sponsorQuestId),
            name: 'Sponsor Overlap',
            quest_type: 'sponsor',
            publication_status: 'published',
            status: 'open',
            reward_model: 'task_v2',
            start_date: new Date('2026-08-10T00:00:00.000Z'),
            end_date: new Date('2026-08-20T00:00:00.000Z'),
          });

          // Covering range returns GGQ, not newer sponsor quest
          const covering = await adapter.findPublishedQuestCoveringRange(
            '2026-08-01',
            '2026-08-31',
          );
          expect(String(covering?._id)).toBe(ggqQuestId);

          const linkedBrands = await adapter.loadLinkedBrandNames([
            { brand_id: brandEnabledId },
            { brand_id: brandDisabledId },
          ]);
          expect(linkedBrands.get(brandEnabledId)).toBe('Brand Enabled');
          expect(linkedBrands.has(brandDisabledId)).toBe(false);

          const activeOffers = await adapter.findActiveOffersByIds([
            offerActiveId,
            offerDisabledId,
          ]);
          expect(activeOffers).toHaveLength(1);
          expect(String(activeOffers[0]._id)).toBe(offerActiveId);

          const legacyExtra = await adapter.findLegacyExtraPointOffers([]);
          expect(legacyExtra).toEqual([{ merchant_id: 77, extra_point: 40 }]);
          expect(
            await adapter.findLegacyExtraPointOffers([offerActiveId]),
          ).toEqual([]);

          // Task v2 leaderboard + Legacy quest rank parts + latest conversion date
          await db.execute(pgSql`
          INSERT INTO ${pointsTable} (
            id, user_id, user_id_kind, point, conversion_id, "type", action,
            idempotency_key, created_at, updated_at
          ) VALUES
          (${newHexId()}, ${userTh}, 'objectid', 300, 1001, 'add', 'purchase',
            NULL, ${convTime}::timestamptz, ${convTime}::timestamptz),
          (${newHexId()}, ${userTh}, 'objectid', 999, 1001, 'add', ${PURCHASE_BALANCE_ONLY_ACTION},
            NULL, ${convTime}::timestamptz, ${convTime}::timestamptz),
          (${newHexId()}, ${userTh}, 'objectid', 25, 0, 'add', 'referral',
            NULL, ${convTime}::timestamptz, ${convTime}::timestamptz),
          (${newHexId()}, ${userTh}, 'objectid', 50, 0, 'add', 'reward_quest_social:fb:share:1',
            NULL, ${convTime}::timestamptz, ${convTime}::timestamptz),
          (${newHexId()}, ${userTh}, 'objectid', 120, 0, 'add', 'quest_reward',
            ${`quest:${sponsorQuestId}:task:t1:user:${userTh}`}, ${convTime}::timestamptz, ${convTime}::timestamptz),
          (${newHexId()}, ${userTh}, 'objectid', 80, 0, 'add', 'quest_reward',
            ${`quest:${sponsorQuestId}:task:t2:referrer:${userTh}`}, ${convTime}::timestamptz, ${convTime}::timestamptz),
          (${newHexId()}, ${userTh}, 'objectid', 30, 0, 'remove', 'quest_reversal',
            ${`quest:${sponsorQuestId}:task:t1:user:${userTh}:rev`}, ${convTime}::timestamptz, ${convTime}::timestamptz)
        `);

          const taskV2Rows =
            await adapter.findTaskV2QuestRankRows(sponsorQuestId);
          expect(taskV2Rows).toHaveLength(1);
          expect(taskV2Rows[0].point).toBe(170);
          expect(taskV2Rows[0].extra_point_referral).toBe(80);

          const legacyParts = await adapter.findLegacyQuestRankParts({
            startDate: '2026-08-01T00:00:00.000Z',
            endDate: '2026-08-31T23:59:59.999Z',
            extraOffer: [{ merchant_id: 77, extra_point: 40 }],
            userId: userTh,
          });
          expect(legacyParts.extraPointReference).toHaveLength(1);
          expect(legacyParts.extraPointReference[0].totalExtraPoints).toBe(25);
          expect(legacyParts.addPointSocial).toHaveLength(1);
          expect(legacyParts.addPointSocial[0].totalAddPointSocial).toBe(50);
          expect(legacyParts.pointsList).toHaveLength(1);
          // 300 + 40 (extraOffer) + 50 (>= 300 bonus) = 390; balance-only 999 excluded
          expect(legacyParts.pointsList[0].extra_point_received).toBe(40);
          expect(legacyParts.pointsList[0].bonus_over_300_received).toBe(50);
          expect(legacyParts.pointsList[0].point).toBe(390);

          const latestDate = await adapter.findLatestPointConversionDate();
          expect(latestDate?.toISOString()).toBe(convTime);

          const adminQuestWithCountries =
            await adapter.findQuestByIdForAdminLeaderboard(ggqQuestId, true);
          expect(
            (adminQuestWithCountries?.tasks as Array<Record<string, any>>)?.[0]
              ?.offer?.countries,
          ).toBe('TH');

          // Deeplinks summary + offer_id_kind='string' ignored
          await db.execute(pgSql`
          INSERT INTO ${deeplinksTable} (
            id, offer_id, offer_id_text, offer_id_kind, merchant_id,
            deeplink, click_date, click_date_kind
          ) VALUES
          (${newHexId()}, 501, NULL, 'number', 77,
            'https://go/older', ARRAY['2026-08-10T00:00:00Z'::timestamptz], 'array'),
          (${newHexId()}, 501, NULL, 'number', 77,
            'https://go/newest', ARRAY['2026-08-12T00:00:00Z'::timestamptz, '2026-08-14T00:00:00Z'::timestamptz], 'array'),
          (${newHexId()}, NULL, '501', 'string', 77,
            'https://go/string-id', NULL, NULL)
        `);
          const dlSummary = await adapter.aggregateDeeplinkSummaries([
            { offer_id: 501, merchant_id: 77 },
          ]);
          expect(dlSummary).toHaveLength(1);
          expect(dlSummary[0].generated_count).toBe(2);
          expect(dlSummary[0].sample_deeplink).toBe('https://go/newest');
          expect(dlSummary[0].latest_click?.toISOString()).toBe(
            '2026-08-14T00:00:00.000Z',
          );

          await expect(
            brokenAdapter.findPublishedQuestCoveringRange(
              '2026-08-01',
              '2026-08-31',
            ),
          ).rejects.toThrow();
        },
      );
    });

    it('handles quest CAS updates, overlap/tier checks, extra point mirroring, and social reward lifecycle', async () => {
      await runWithZone(
        tz,
        async ({ pool, schema, adapter, brokenAdapter }) => {
          const db = toPgExecutor(pool);
          const offersTable = pgTable('offers', schema);
          const questsTable = pgTable('quests', schema);
          const tiersTable = pgTable('membership_tiers', schema);

          const activeTierId = newHexId();
          const inactiveTierId = newHexId();
          await db.execute(pgSql`
          INSERT INTO ${tiersTable} (id, name, is_active) VALUES
          (${activeTierId}, 'Gold', TRUE),
          (${inactiveTierId}, 'Bronze', FALSE)
        `);
          expect(
            await adapter.findActiveMembershipTierIds([
              activeTierId,
              inactiveTierId,
            ]),
          ).toEqual([activeTierId]);

          const offer1 = newHexId();
          const offer2 = newHexId();
          await db.execute(pgSql`
          INSERT INTO ${offersTable} (id, offer_id, merchant_id, extra_point, disabled, cashback_allowed) VALUES
          (${offer1}, 601, 61, 10, FALSE, TRUE),
          (${offer2}, 602, 62, 1, FALSE, TRUE)
        `);

          await adapter.mirrorActiveQuestExtraPoints({
            resetOfferIds: [offer1],
            activeOfferPoints: [{ offerId: offer2, extraPoint: 35 }],
          });
          const mirrored = await db.query<{
            id: string;
            extra_point: string;
          }>(pgSql`
          SELECT id, extra_point FROM ${offersTable} WHERE id = ANY(${[offer1, offer2]}::text[])
        `);
          const extraMap = new Map(
            mirrored.map((r) => [r.id, Number(r.extra_point)]),
          );
          expect(extraMap.get(offer1)).toBe(1);
          expect(extraMap.get(offer2)).toBe(35);

          const questId = newHexId();
          const futureStart = new Date('2099-01-01T00:00:00.000Z');
          const futureEnd = new Date('2099-01-31T23:59:59.000Z');
          await insertQuestRow(db, questsTable, {
            _id: new Types.ObjectId(questId),
            name: 'Future Quest',
            quest_type: 'ggq',
            publication_status: 'published',
            status: 'scheduled',
            reward_model: 'task_v2',
            start_date: futureStart,
            end_date: futureEnd,
            tasks: [],
            rewards: [],
          });

          expect(await adapter.findStoredQuestType(questId)).toBe('ggq');
          const overlapping = await adapter.findOverlappingQuest({
            startDate: new Date('2099-01-10T00:00:00.000Z'),
            endDate: new Date('2099-01-20T00:00:00.000Z'),
            excludeQuestId: newHexId(),
            questType: 'ggq',
          });
          expect(overlapping?.name).toBe('Future Quest');
          // Sponsor skips overlap
          expect(
            await adapter.findOverlappingQuest({
              startDate: new Date('2099-01-10T00:00:00.000Z'),
              endDate: new Date('2099-01-20T00:00:00.000Z'),
              excludeQuestId: newHexId(),
              questType: 'sponsor',
            }),
          ).toBeNull();

          // Update tasks CAS (revision 0 -> 1)
          const tasksUpdated = await adapter.updateQuestTasks({
            questId,
            expectedRevision: 0,
            currentConfigRevisionUndefined: true,
            economicChange: true,
            questStarted: false,
            requireDraftPublication: false,
            requireUnfrozenTaskV2: true,
            now: new Date('2026-08-01T00:00:00.000Z'),
            patch: {
              reward_model: 'task_v2',
              timezone: 'Asia/Bangkok',
              audience: { kind: 'membership_tiers', tier_ids: [activeTierId] },
              reward_caps: {
                max_awards_per_user: 2,
                max_referrals_per_user: 3,
              },
              tasks: [
                {
                  task_key: 'k1',
                  task_type: 'brand_purchase',
                  offer: new Types.ObjectId(offer2),
                  offer_id: 602,
                  merchant_id: 62,
                  extra_point: 35,
                  points: 35,
                  enabled: true,
                },
              ],
              hidden_backup_offer_ids: [offer1],
            },
          });
          expect(tasksUpdated?.config_revision).toBe(1);

          // Stale CAS fails
          expect(
            await adapter.updateQuestTasks({
              questId,
              expectedRevision: 0,
              currentConfigRevisionUndefined: false,
              economicChange: false,
              questStarted: false,
              requireDraftPublication: false,
              requireUnfrozenTaskV2: false,
              now: new Date('2026-08-01T00:00:00.000Z'),
              patch: {
                reward_model: 'task_v2',
                timezone: 'Asia/Bangkok',
                audience: { kind: 'all' },
                reward_caps: {},
                tasks: [],
                hidden_backup_offer_ids: [],
              },
            }),
          ).toBeNull();

          // Update rewards CAS (1 -> 2)
          const rewardsUpdated = await adapter.updateQuestRewards({
            questId,
            expectedRevision: 1,
            currentConfigRevisionUndefined: false,
            rewardQuestStarted: false,
            requireDraftPublication: false,
            requireUnfrozenTaskV2: true,
            now: new Date('2026-08-01T00:00:00.000Z'),
            patch: {
              rewards: [{ rank: 1, reward: 500, currency: 'THB' }],
              reward_distribution_mode: 'immediate',
              reward_distribution_delay_days: 0,
              reward_distribution_scheduled_at: null,
            },
          });
          expect(rewardsUpdated?.config_revision).toBe(2);

          // Update campaign CAS (0 -> 1)
          const campUpdated = await adapter.updateQuestCampaign({
            questId,
            expectedRevision: 0,
            currentCampaignRevisionUndefined: true,
            campaignEconomicChange: false,
            expectedConfigRevision: 2,
            currentConfigRevisionUndefined: false,
            requireDraftPublication: false,
            taskV2EconomicChange: false,
            now: new Date('2026-08-01T00:00:00.000Z'),
            patch: { name: 'Renamed Future Quest' },
          });
          expect(campUpdated?.campaign_revision).toBe(1);
          expect(campUpdated?.name).toBe('Renamed Future Quest');

          // Close quest CAS (1 -> 2)
          const closed = await adapter.closeQuest(questId, 1);
          expect(closed?.status).toBe('close');
          expect(closed?.campaign_revision).toBe(2);

          // Social reward lifecycle
          const liveGgqId = newHexId();
          await insertQuestRow(db, questsTable, {
            _id: new Types.ObjectId(liveGgqId),
            name: 'Social GGQ',
            quest_type: 'ggq',
            publication_status: 'published',
            status: 'open',
            reward_model: 'legacy_v1',
            legacy_payout_reconciliation_status: 'ready',
            legacy_payout_reconciliation_version: 1,
            start_date: new Date('2020-01-01T00:00:00.000Z'),
            end_date: new Date('2099-12-31T23:59:59.000Z'),
          });

          const liveList = await adapter.findLiveQuests();
          expect(liveList.some((q) => String(q._id) === liveGgqId)).toBe(true);
          const reconciledOpen = await adapter.findReconciledOpenGgqQuest();
          expect(String(reconciledOpen?._id)).toBe(liveGgqId);
          const reconciledById =
            await adapter.findReconciledQuestById(liveGgqId);
          expect(String(reconciledById?._id)).toBe(liveGgqId);

          const userId = newHexId();
          const payoutKey = `social:${liveGgqId}:${userId}:fb:follow`;
          const sr1 = await adapter.upsertSocialReward({
            userId,
            questId: liveGgqId,
            type: 'fb',
            action: 'follow',
            payoutKey,
          });
          expect(sr1?.reward_status).toBe(false);
          const sr2 = await adapter.upsertSocialReward({
            userId,
            questId: liveGgqId,
            type: 'fb',
            action: 'follow',
            payoutKey,
          });
          expect(String(sr2?._id)).toBe(String(sr1?._id));

          const fetchedSr = await adapter.findSocialRewardByIdAndUser(
            String(sr1?._id),
            userId,
          );
          expect(fetchedSr?.type).toBe('fb');
          expect(
            await adapter.countCompletedSocialRewards(liveGgqId, userId),
          ).toBe(0);

          const claimed = await adapter.claimSocialRewardIfUnclaimed({
            id: String(sr1?._id),
            userId,
            payoutKey,
          });
          expect(claimed?.reward_status).toBe(true);
          expect(
            await adapter.countCompletedSocialRewards(liveGgqId, userId),
          ).toBe(1);

          // Concurrent second claim returns winner row
          const claimedAgain = await adapter.claimSocialRewardIfUnclaimed({
            id: String(sr1?._id),
            userId,
            payoutKey,
          });
          expect(claimedAgain?.reward_status).toBe(true);

          // Mismatched payoutKey throws 409
          await expect(
            adapter.claimSocialRewardIfUnclaimed({
              id: String(sr1?._id),
              userId,
              payoutKey: 'wrong-key',
            }),
          ).rejects.toThrow(HttpException);

          await expect(brokenAdapter.findLiveQuests()).rejects.toThrow();
        },
      );
    });
  });
});
