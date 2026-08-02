import { randomUUID } from 'node:crypto';
import { Db, MongoClient, ObjectId } from 'mongodb';
import { migrateWithdrawMethodIdentityIndex } from './withdraw-method-index.migration';

const mongoTestUri = process.env.MONGO_TEST_URI;
const describeWithMongo = mongoTestUri ? describe : describe.skip;

describeWithMongo('withdraw method identity index real-Mongo contract', () => {
  let client: MongoClient;
  let database: Db;

  beforeAll(async () => {
    client = new MongoClient(mongoTestUri as string);
    await client.connect();
    database = client.db(`gogocash_index_${randomUUID().replaceAll('-', '')}`);
  });

  afterAll(async () => {
    if (database) await database.dropDatabase();
    if (client) await client.close();
  });

  it('allows exactly one of two concurrent inserts for the same member and account', async () => {
    const report = await migrateWithdrawMethodIdentityIndex(database as never, {
      apply: true,
    });
    expect(report).toMatchObject({ ready: true });

    const collection = database.collection('withdrawmethods');
    const identity = {
      account_no: '0012345678',
      user_id: new ObjectId(),
    };
    const results = await Promise.allSettled([
      collection.insertOne({ ...identity, account_name: 'First' }),
      collection.insertOne({ ...identity, account_name: 'Second' }),
    ]);

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    const rejected = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(rejected?.reason).toMatchObject({ code: 11000 });
    await expect(collection.countDocuments(identity)).resolves.toBe(1);
  });
});
