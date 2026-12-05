/**
 * The one-active-cart index migration (#6464, fix before Part K6) on a real
 * MongoDB: the dry run counts members with more than one active cart and
 * changes nothing; apply refuses while any exist, then creates the index.
 *
 * Run: npm run test:mongo -- src/catalog/cart-active-index.migration.mongo.spec.ts
 */
import { randomUUID } from 'node:crypto';

import { MongoClient, ObjectId, type Db } from 'mongodb';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import {
  ACTIVE_CART_INDEX,
  migrateActiveCartIndex,
  type ActiveCartIndexDatabase,
} from './cart-active-index.migration';

const URI = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = URI ? describe : describe.skip;

const CART_A1 = new ObjectId('0000000000000000000c6401');
const CART_A2 = new ObjectId('0000000000000000000c6402');
const CART_B = new ObjectId('0000000000000000000c6403');
const CART_A_OLD = new ObjectId('0000000000000000000c6404');

describeMongo('active cart index migration (#6464)', () => {
  let client: MongoClient;
  let db: Db;

  const asDatabase = () => db as unknown as ActiveCartIndexDatabase;
  const carts = () => db.collection(ACTIVE_CART_INDEX.collection);
  const indexNames = async () =>
    (await carts().indexes()).map((index) => index.name);

  beforeEach(async () => {
    client = new MongoClient(
      localMongoDatabaseUri(
        URI!,
        `cart_active_index_${randomUUID().slice(0, 8)}`,
      ),
    );
    await client.connect();
    db = client.db();
  });

  afterEach(async () => {
    await db?.dropDatabase();
    await client?.close();
  });

  it('reports a missing index on an empty database and builds nothing in a dry run', async () => {
    const report = await migrateActiveCartIndex(asDatabase(), {
      apply: false,
    });
    expect(report).toMatchObject({
      applied: false,
      ready: false,
      membersWithDuplicateActiveCarts: 0,
      index: { action: 'missing' },
    });
    expect(await db.listCollections().toArray()).toEqual([]);
  });

  it('counts members with more than one active cart, read-only, and apply refuses', async () => {
    await carts().insertMany([
      { _id: CART_A1, user_id: 'member-a', status: 'active', items: [] },
      { _id: CART_A2, user_id: 'member-a', status: 'active', items: [] },
      { _id: CART_A_OLD, user_id: 'member-a', status: 'converted', items: [] },
      { _id: CART_B, user_id: 'member-b', status: 'active', items: [] },
    ]);
    const before = await carts().find().sort({ _id: 1 }).toArray();

    const dryRun = await migrateActiveCartIndex(asDatabase(), {
      apply: false,
    });
    expect(dryRun).toMatchObject({
      ready: false,
      membersWithDuplicateActiveCarts: 1,
      duplicates: [
        {
          userId: 'member-a',
          cartIds: [CART_A1.toHexString(), CART_A2.toHexString()],
        },
      ],
      index: { action: 'blocked' },
    });

    await expect(
      migrateActiveCartIndex(asDatabase(), { apply: true }),
    ).rejects.toThrow(/1 member\(s\) hold more than one active cart/);

    expect(await indexNames()).not.toContain(ACTIVE_CART_INDEX.name);
    expect(await carts().find().sort({ _id: 1 }).toArray()).toEqual(before);
  });

  it('creates the partial unique index once the data is clean, and is ready on a second run', async () => {
    await carts().insertMany([
      { _id: CART_A1, user_id: 'member-a', status: 'active', items: [] },
      { _id: CART_A_OLD, user_id: 'member-a', status: 'converted', items: [] },
      { _id: CART_A2, user_id: 'member-a', status: 'abandoned', items: [] },
    ]);

    const applied = await migrateActiveCartIndex(asDatabase(), {
      apply: true,
    });
    expect(applied).toMatchObject({
      ready: true,
      index: { action: 'created' },
    });
    const index = (await carts().indexes()).find(
      (row) => row.name === ACTIVE_CART_INDEX.name,
    );
    expect(index).toMatchObject({
      key: { user_id: 1 },
      unique: true,
      partialFilterExpression: { status: 'active' },
    });

    const again = await migrateActiveCartIndex(asDatabase(), { apply: true });
    expect(again).toMatchObject({ ready: true, index: { action: 'ready' } });

    // The index refuses a second active cart and allows more inactive ones.
    await expect(
      carts().insertOne({ user_id: 'member-a', status: 'active', items: [] }),
    ).rejects.toMatchObject({ code: 11000, keyPattern: { user_id: 1 } });
    await carts().insertOne({
      user_id: 'member-a',
      status: 'converted',
      items: [],
    });
  });

  it('refuses a same-named index that does not enforce the rule', async () => {
    await carts().createIndex({ user_id: 1 }, { name: ACTIVE_CART_INDEX.name });
    const dryRun = await migrateActiveCartIndex(asDatabase(), {
      apply: false,
    });
    expect(dryRun).toMatchObject({
      ready: false,
      index: { action: 'conflict' },
    });
    await expect(
      migrateActiveCartIndex(asDatabase(), { apply: true }),
    ).rejects.toThrow(/does not enforce one active cart per member/);
  });

  // Each index below differs from the right one in one clause only.
  it.each([
    ['unique without the partial filter', { unique: true }],
    [
      'the partial filter without unique',
      { partialFilterExpression: ACTIVE_CART_INDEX.partialFilterExpression },
    ],
    [
      'the right index, hidden',
      {
        unique: true,
        partialFilterExpression: ACTIVE_CART_INDEX.partialFilterExpression,
        hidden: true,
      },
    ],
  ])('refuses a same-named index with %s', async (_label, options) => {
    await carts().createIndex(ACTIVE_CART_INDEX.key, {
      name: ACTIVE_CART_INDEX.name,
      ...options,
    });
    const dryRun = await migrateActiveCartIndex(asDatabase(), {
      apply: false,
    });
    expect(dryRun).toMatchObject({
      ready: false,
      index: { action: 'conflict' },
    });
    await expect(
      migrateActiveCartIndex(asDatabase(), { apply: true }),
    ).rejects.toThrow(/does not enforce one active cart per member/);
  });
});
