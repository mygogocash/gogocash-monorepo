import mongoose, { type ClientSession, type Connection } from 'mongoose';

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

  // The driver copy Mongoose uses: withTransaction checks the class.
  const serverError = (message: string, code: number, transient: boolean) => {
    const error = new mongoose.mongo.MongoServerError({ message, code });
    if (transient) error.addErrorLabel('TransientTransactionError');
    return error;
  };

  // Every session the adapter opens is wrapped: failNextCommit() makes its
  // next commit fail once with a transient error, as a write conflict at
  // commit would, and ended counts endSession calls.
  let commitFailures = 0;
  let ended = 0;
  beforeEach(() => {
    commitFailures = 0;
    ended = 0;
    const realStart = Object.getPrototypeOf(connection).startSession.bind(
      connection,
    ) as (...args: never[]) => Promise<ClientSession>;
    jest.spyOn(connection, 'startSession').mockImplementation((async (
      ...args: never[]
    ) => {
      const session = await realStart(...args);
      const realCommit = session.commitTransaction.bind(session);
      session.commitTransaction = (async () => {
        if (commitFailures > 0) {
          commitFailures -= 1;
          // A failed commit leaves the transaction aborted, as the server does.
          await session.abortTransaction();
          // NoSuchTransaction, not 112: only the label may decide a retry.
          throw serverError('planned commit conflict', 251, true);
        }
        return realCommit();
      }) as typeof session.commitTransaction;
      const realEnd = session.endSession.bind(session);
      session.endSession = (async () => {
        ended += 1;
        return realEnd();
      }) as typeof session.endSession;
      return session;
    }) as never);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describeTransactionContract('MongoDB', () => ({
    port: () => new MongoTransactionAdapter(connection),
    insert: async (tx: TransactionToken, key: string) => {
      await rows().insertOne({ key }, { session: mongoSessionOf(tx) });
    },
    committed: (key: string) => rows().countDocuments({ key }),
    transientError: () => serverError('planned write conflict', 112, true),
    nonTransientError: () => serverError('planned duplicate key', 11000, false),
    failNextCommit: () => {
      commitFailures = 1;
    },
  }));

  it('refuses a token that did not come from this adapter, even one that carries a session', async () => {
    expect(() => mongoSessionOf({ kind: 'transaction-token' })).toThrow(
      'not a MongoDB transaction token',
    );
    const session = await connection.startSession();
    try {
      const lookalike = {
        kind: 'transaction-token',
        session,
      } as TransactionToken;
      expect(() => mongoSessionOf(lookalike)).toThrow(
        'not a MongoDB transaction token',
      );
    } finally {
      await session.endSession();
    }
  });

  it('ends the session after a commit and after a throw', async () => {
    const port = new MongoTransactionAdapter(connection);
    await port.run(async (tx) => {
      await rows().insertOne(
        { key: 'ends-after-commit' },
        { session: mongoSessionOf(tx) },
      );
    });
    expect(ended).toBe(1);
    await expect(
      port.run(async () => {
        throw new Error('planned');
      }),
    ).rejects.toThrow('planned');
    expect(ended).toBe(2);
  });
});
