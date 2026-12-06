import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import {
  TelegramAuthReplay,
  TelegramAuthReplaySchema,
  type TelegramAuthReplayDocument,
} from './schemas/telegram-auth-replay.schema';
import { MongoTelegramAuthReplayAdapter } from './telegram-auth-replay.mongo.adapter';
import {
  DUPLICATE_EXPIRY,
  describeTelegramAuthReplayPortContract,
} from './telegram-auth-replay.port.contract';

/**
 * #6399 Part 11: the Telegram replay ledger port's contract on a real replica
 * set (`npm run test:mongo -w gogocash-api`; skips without one). The unique
 * digest and the TTL index are the server's own. The broken port reads and
 * writes a view that fails every read and refuses every write. The duplicate
 * port writes a copy of the collection with a second unique index, on the
 * expiry, that already holds a row with `DUPLICATE_EXPIRY`: the upsert's
 * insert is refused with a real E11000, as a concurrent redemption that
 * inserted the same digest first refuses it.
 */
const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = uri ? describe : describe.skip;
const COLLECTION = 'telegramauthreplays';
const REFUSED = `${COLLECTION}_refused`;
const DUPLICATE = `${COLLECTION}_duplicate`;

describeMongo('MongoTelegramAuthReplayAdapter on a real replica set', () => {
  let connection: Connection;
  let model: Model<TelegramAuthReplayDocument>;
  let broken: Model<TelegramAuthReplayDocument>;
  let duplicate: Model<TelegramAuthReplayDocument>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(
        localMongoDatabaseUri(
          uri!,
          `telegram_replay_p11_${new Types.ObjectId()}`,
        ),
        { autoIndex: false, autoCreate: false },
      )
      .asPromise();
    model = connection.model<TelegramAuthReplayDocument>(
      TelegramAuthReplay.name,
      TelegramAuthReplaySchema,
    );
    await model.createCollection();
    await model.createIndexes();
    await createFailingView(connection, COLLECTION, REFUSED);
    broken = connection.model<TelegramAuthReplayDocument>(
      'RefusedTelegramAuthReplay',
      TelegramAuthReplaySchema,
      REFUSED,
    );
    const store = await connection.db!.createCollection(DUPLICATE);
    await store.createIndex({ signature_digest: 1 }, { unique: true });
    await store.createIndex({ expires_at: 1 }, { unique: true });
    duplicate = connection.model<TelegramAuthReplayDocument>(
      'DuplicateTelegramAuthReplay',
      TelegramAuthReplaySchema,
      DUPLICATE,
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  describeTelegramAuthReplayPortContract('mongo', {
    port: () => new MongoTelegramAuthReplayAdapter(model),
    brokenPort: () => new MongoTelegramAuthReplayAdapter(broken),
    duplicatePort: async () => {
      await duplicate.collection.deleteMany({});
      await duplicate.collection.insertOne({
        signature_digest: 'z'.repeat(64),
        expires_at: DUPLICATE_EXPIRY,
      });
      return new MongoTelegramAuthReplayAdapter(duplicate);
    },
    reset: async () => {
      await model.collection.deleteMany({});
    },
    seed: async (rows) => {
      await model.collection.insertMany(rows.map((row) => ({ ...row })));
    },
    stored: async () =>
      (await model.collection.find().sort({ _id: 1 }).toArray()).map(
        ({ createdAt: _c, updatedAt: _u, __v: _v, ...row }) => row,
      ),
  });

  it('keeps the collection name, the unique digest and the TTL expiry', async () => {
    expect(model.collection.name).toBe(COLLECTION);
    const indexes = (await model.collection.indexes()).map(
      ({ name, key, unique, expireAfterSeconds }) => ({
        name,
        key,
        unique,
        expireAfterSeconds,
      }),
    );
    expect(indexes).toEqual(
      expect.arrayContaining([
        {
          name: 'signature_digest_1',
          key: { signature_digest: 1 },
          unique: true,
          expireAfterSeconds: undefined,
        },
        {
          name: 'ttl_telegram_auth_replay',
          key: { expires_at: 1 },
          unique: undefined,
          expireAfterSeconds: 0,
        },
      ]),
    );
  });
});
