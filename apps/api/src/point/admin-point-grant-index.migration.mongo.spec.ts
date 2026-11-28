import mongoose, { type Connection, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  migrateAdminPointGrantIndexes,
  type AdminPointGrantIndexDatabase,
} from './admin-point-grant-index.migration';
import {
  ADMIN_POINT_GRANT_INDEXES,
  AdminPointGrant,
  AdminPointGrantSchema,
  ensureAdminPointGrantIndexes,
} from './schemas/admin-point-grant.schema';

/**
 * #4970 S1 on a REAL local Mongo: the dry-run writes nothing (not even the
 * collection), apply builds the five indexes, a second apply changes nothing,
 * and the unique and partial indexes do what the contract says. Each test
 * uses its own throwaway database on a loopback server and drops it.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback mongodb:// URI, for example
 * mongodb://127.0.0.1:27027/?replicaSet=rs0&directConnection=true.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const NAMES = ADMIN_POINT_GRANT_INDEXES.map((index) => index.name);

describeLocalMongo('admin_point_grants indexes on a real local Mongo', () => {
  jest.setTimeout(60_000);
  let connection: Connection;
  let database: string;
  let seq = 0;

  const nativeDb = () =>
    connection.db as unknown as AdminPointGrantIndexDatabase & Connection['db'];
  const collection = () => connection.db.collection('admin_point_grants');

  beforeEach(async () => {
    seq += 1;
    database = `point_grant_s1_${process.pid}_${Date.now()}_${seq}`;
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
  });

  afterEach(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const indexNames = async () =>
    (await collection().indexes()).map((index) => index.name).sort();

  const grant = (overrides: Record<string, unknown> = {}) => ({
    status: 'scheduled',
    when: 'later',
    give_at: new Date('2026-12-01T03:00:00.000Z'),
    user_id: new Types.ObjectId(),
    point_name: 'Welcome gift',
    points: 500,
    action: 'admin_grant:Welcome gift',
    idempotency_key: `key-${new Types.ObjectId().toHexString()}`,
    asked_by: 'admin-7',
    asked_by_name: 'Admin A',
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  });

  it('dry-run reports five missing indexes and creates no collection', async () => {
    const report = await migrateAdminPointGrantIndexes(nativeDb(), {
      apply: false,
    });
    expect(report.indexes.map((row) => row.action)).toEqual(
      NAMES.map(() => 'missing'),
    );
    expect(report.ready).toBe(false);
    const collections = await connection.db
      .listCollections({ name: 'admin_point_grants' })
      .toArray();
    expect(collections).toEqual([]);
  });

  it('apply builds the five indexes with the contract options, and a second apply changes nothing', async () => {
    const first = await migrateAdminPointGrantIndexes(nativeDb(), {
      apply: true,
    });
    expect(first.indexes.map((row) => row.action)).toEqual(
      NAMES.map(() => 'created'),
    );
    expect(first.ready).toBe(true);
    expect(await indexNames()).toEqual([...NAMES, '_id_'].sort());

    const stored = await collection().indexes();
    for (const wanted of ADMIN_POINT_GRANT_INDEXES) {
      const found = stored.find((index) => index.name === wanted.name);
      expect(found?.key).toEqual(wanted.key);
      expect(found?.unique).toBe(wanted.unique);
      expect(found?.partialFilterExpression).toEqual(
        wanted.partialFilterExpression,
      );
    }

    const second = await migrateAdminPointGrantIndexes(nativeDb(), {
      apply: true,
    });
    expect(second.indexes.map((row) => row.action)).toEqual(
      NAMES.map(() => 'ready'),
    );
    expect(await indexNames()).toEqual([...NAMES, '_id_'].sort());

    const dry = await migrateAdminPointGrantIndexes(nativeDb(), {
      apply: false,
    });
    expect(dry.ready).toBe(true);
  });

  it('ensureAdminPointGrantIndexes builds the same five through the model', async () => {
    const model = connection.model(AdminPointGrant.name, AdminPointGrantSchema);
    await ensureAdminPointGrantIndexes(model);
    await ensureAdminPointGrantIndexes(model);
    expect(await indexNames()).toEqual([...NAMES, '_id_'].sort());
    const report = await migrateAdminPointGrantIndexes(nativeDb(), {
      apply: false,
    });
    expect(report.ready).toBe(true);
  });

  it('refuses a second grant with the same command key', async () => {
    await migrateAdminPointGrantIndexes(nativeDb(), { apply: true });
    await collection().insertOne(grant({ idempotency_key: 'same-key' }));
    await expect(
      collection().insertOne(grant({ idempotency_key: 'same-key' })),
    ).rejects.toMatchObject({ code: 11000 });
  });

  it('refuses two given grants on one ledger row but not two other-status rows', async () => {
    await migrateAdminPointGrantIndexes(nativeDb(), { apply: true });
    const ledger = new Types.ObjectId();
    await collection().insertOne(
      grant({ status: 'given', ledger_point_id: ledger }),
    );
    await expect(
      collection().insertOne(
        grant({ status: 'given', ledger_point_id: ledger }),
      ),
    ).rejects.toMatchObject({ code: 11000 });
    await collection().insertOne(
      grant({ status: 'cancelled', ledger_point_id: ledger }),
    );
    await collection().insertOne(
      grant({ status: 'cancelled', ledger_point_id: ledger }),
    );
    expect(await collection().countDocuments({ ledger_point_id: ledger })).toBe(
      3,
    );
  });

  it('indexes only scheduled rows in due and only waiting rows in expiry', async () => {
    await migrateAdminPointGrantIndexes(nativeDb(), { apply: true });
    await collection().insertMany([
      grant({ status: 'scheduled' }),
      grant({ status: 'given' }),
      grant({
        status: 'waiting_approval',
        when: 'approval',
        give_at: undefined,
      }),
    ]);
    const stats = await collection()
      .aggregate([{ $indexStats: {} }])
      .toArray();
    expect(stats.map((row) => row.name).sort()).toEqual(
      [...NAMES, '_id_'].sort(),
    );
    const due = await collection()
      .find({ status: 'scheduled' })
      .hint('admin_point_grant_due')
      .toArray();
    expect(due).toHaveLength(1);
    const expiry = await collection()
      .find({ status: 'waiting_approval' })
      .hint('admin_point_grant_expiry')
      .toArray();
    expect(expiry).toHaveLength(1);
  });

  it('leaves a conflicting index in place and reports it', async () => {
    await collection().createIndex(
      { created_at: 1 },
      { name: 'admin_point_grant_list' },
    );
    const report = await migrateAdminPointGrantIndexes(nativeDb(), {
      apply: true,
    });
    expect(
      report.indexes.find((row) => row.name === 'admin_point_grant_list')
        ?.action,
    ).toBe('conflict');
    expect(report.ready).toBe(false);
    const stored = await collection().indexes();
    expect(
      stored.find((index) => index.name === 'admin_point_grant_list')?.key,
    ).toEqual({ created_at: 1 });
  });
});
