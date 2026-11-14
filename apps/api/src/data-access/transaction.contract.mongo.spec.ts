import mongoose, { type Connection } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { describeTransactionContract } from './transaction.contract';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from './transaction.mongo.adapter';
import type { TransactionToken } from './transaction.port';

/**
 * #6395 Part 1: the transaction port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoTransactionAdapter on a real MongoDB (#6395)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_tx_${process.pid}_${Date.now()}`;
  let connection: Connection;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database))
      .asPromise();
    // A collection must exist before a transaction writes to it on older servers.
    await connection.createCollection('tx_contract_rows');
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const rows = () => connection.collection('tx_contract_rows');

  describeTransactionContract('MongoDB', () => ({
    port: () => new MongoTransactionAdapter(connection),
    insert: async (tx: TransactionToken, key: string) => {
      await rows().insertOne({ key }, { session: mongoSessionOf(tx) });
    },
    committed: (key: string) => rows().countDocuments({ key }),
    transientError: () => {
      // The driver copy Mongoose uses: withTransaction checks the class.
      const error = new mongoose.mongo.MongoServerError({
        message: 'planned write conflict',
        code: 112,
      });
      error.addErrorLabel('TransientTransactionError');
      return error;
    },
  }));

  it('refuses a token that did not come from this adapter', () => {
    expect(() => mongoSessionOf({ kind: 'transaction-token' })).toThrow(
      'not a MongoDB transaction token',
    );
  });

  it('ends the session after a throw', async () => {
    let ended = 0;
    const realStart = connection.startSession.bind(connection);
    const spy = jest
      .spyOn(connection, 'startSession')
      .mockImplementation((async () => {
        const session = await realStart();
        const realEnd = session.endSession.bind(session);
        session.endSession = (async () => {
          ended += 1;
          return realEnd();
        }) as typeof session.endSession;
        return session;
      }) as never);
    try {
      await expect(
        new MongoTransactionAdapter(connection).run(async () => {
          throw new Error('planned');
        }),
      ).rejects.toThrow('planned');
      expect(ended).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});
